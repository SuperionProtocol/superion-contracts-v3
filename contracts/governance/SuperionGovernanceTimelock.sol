// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/governance/TimelockController.sol";

interface IGovernanceSafe {
    function getOwners() external view returns (address[] memory);
    function getThreshold() external view returns (uint256);
    function getStorageAt(uint256 offset, uint256 length) external view returns (bytes memory);
}

interface IOfficialMarket {
    function staking() external view returns (address);
    function superToken() external view returns (address);
    function hasRole(bytes32 role, address account) external view returns (bool);
}

interface IStakingAccess {
    function hasRole(bytes32 role, address account) external view returns (bool);
    function revokeRole(bytes32 role, address account) external;
    function totalSupply() external view returns (uint256);
}

/// @title SuperionGovernanceTimelock (LOCAL PROTOTYPE)
/// @notice OpenZeppelin TimelockController plus:
///  1. the minimum delay can never be below 48 hours (construction and updateDelay);
///  2. ROLE RECIPIENT RULE (approved): every `grantRole` executed by this timelock (the only admin of the
///     marketplace, staking and token in the governed wiring, and of itself) is checked:
///       - DEFAULT_ADMIN_ROLE (role admin / "accordeur de rôles")  -> only this timelock;
///       - OPERATOR_ROLE (staking operator)                       -> ONLY the official marketplace recorded
///         here (approved: no arbitrary contract, even one controlled by a single person);
///       - every other role (PAUSER, ARBITER, MINTER, PROPOSER, EXECUTOR, CANCELLER, any unknown role)
///         -> only the official Safe recorded here.
///  3. the official Safe can only change through this timelock (`updateSafe`, itself >= 48h), and the new
///     Safe must have threshold >= 2, >= 2 owners and the same guard code installed.
///     Proposer/executor must be that Safe; no extra admin.
///  4. the official marketplace (sole allowed staking operator) can only change through this timelock
///     (`updateMarket`, itself >= 48h); one official marketplace at a time.
///  5. H6 (2026-12-02) + M1 (2026-12-02): `revokeRole` and `renounceRole` executed by this timelock are
///     filtered with the same protection:
///       - OPERATOR_ROLE cannot be revoked from the current officialMarket (would freeze lock/unlock/slash);
///       - DEFAULT_ADMIN_ROLE cannot be revoked/renounced from this timelock (would brick governance).
///     `renounceRole` was previously unfiltered: AccessControl lets the caller (this timelock, during
///     `_execute`) drop its own DEFAULT_ADMIN_ROLE on any target, which H6's revoke filter alone did not stop.
///     Revoking OPERATOR_ROLE from a previous (no longer official) market remains allowed.
///  6. M7 (2026-12-02): `updateMarket` atomically revokes OPERATOR_ROLE from the previous official market
///     on staking (when this timelock is staking admin and the old market still holds the role).
///  7. F1 (2026-12-03): `updateMarket` reverts while that staking still has stSUPER (`totalSupply() > 0`).
///     Locked and unlocked stake are both covered. A new operator cannot be installed over existing stakers.
///     Unbonding and unclaimed rewards stay with their owners (they are not slashable). Migration remains
///     possible once nobody is staked. The marketplace bytecode is NOT changed by this rule.
contract SuperionGovernanceTimelock is TimelockController {
    uint256 public constant MIN_DELAY_FLOOR = 48 hours;
    bytes32 public constant OPERATOR_ROLE = keccak256("OPERATOR_ROLE");
    bytes32 internal constant SAFE_GUARD_SLOT = 0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8;

    /// @notice The official (local test) Safe. Changeable only by this timelock itself.
    address public safe;
    /// @notice The official marketplace: the ONLY allowed recipient of the staking OPERATOR_ROLE.
    ///         Changeable only by this timelock itself (updateMarket, >= 48h).
    address public officialMarket;
    /// @notice Code hash of the guard that every official Safe must have installed.
    bytes32 public immutable guardCodehash;

    error DelayBelowFloor(uint256 delay);
    error InvalidRoleSetup();
    error InvalidGovernanceSafe(address candidate);
    error RoleRecipientNotAllowed(bytes32 role, address account);
    error ProtectedRoleRevocation(bytes32 role, address account);
    error InvalidOfficialMarket(address candidate);
    /// @notice F1: refuse to point staking's operator at a new market while any stSUPER still exists.
    error UpdateMarketWhileStaked(uint256 totalStaked);
    event SafeUpdated(address indexed oldSafe, address indexed newSafe);
    event OfficialMarketUpdated(address indexed oldMarket, address indexed newMarket);

    /// @param market_ address of the official marketplace. It is deployed AFTER this timelock (it needs this
    ///        address as admin), so it is passed as the precomputed CREATE address and the local wiring asserts it
    ///        matches the deployed marketplace before handing over the staking admin.
    constructor(uint256 minDelay, address[] memory proposers, address[] memory executors, address admin, address market_)
        TimelockController(minDelay, proposers, executors, admin)
    {
        if (market_ == address(0)) revert InvalidOfficialMarket(market_);
        officialMarket = market_;
        if (minDelay < MIN_DELAY_FLOOR) revert DelayBelowFloor(minDelay);
        if (admin != address(0) || proposers.length != 1 || executors.length != 1 || proposers[0] != executors[0]) revert InvalidRoleSetup();
        bytes32 g = _safeGuardCodehash(proposers[0]);
        guardCodehash = g;
        safe = proposers[0];
    }

    function updateDelay(uint256 newDelay) public override {
        if (newDelay < MIN_DELAY_FLOOR) revert DelayBelowFloor(newDelay);
        super.updateDelay(newDelay);
    }

    /// @notice Change the official Safe. Only through this timelock (>= 48h). Roles still have to be moved by
    ///         explicit grantRole/revokeRole calls (they can be in the same batch, after this call).
    function updateSafe(address newSafe) external {
        if (msg.sender != address(this)) revert TimelockUnauthorizedCaller(msg.sender);
        if (newSafe == safe || _safeGuardCodehash(newSafe) != guardCodehash) revert InvalidGovernanceSafe(newSafe);
        emit SafeUpdated(safe, newSafe);
        safe = newSafe;
    }

    /// @notice Change the official marketplace (sole allowed staking operator). Only through this timelock (>= 48h).
    ///         Sanity checks only (a contract can lie in its views): the real safeguard is Safe 2-of-3 + public 48h,
    ///         plus F1 below.
    ///         The new marketplace must use the same staking and token and have this timelock as admin. The new
    ///         market's OPERATOR_ROLE still has to be granted (same batch, after this call, is fine).
    ///         F1: reverts `UpdateMarketWhileStaked` when the shared staking's `totalSupply()` is not zero. The supply
    ///         is read from the staking address the current official market already reports (the new market must match
    ///         it, so it cannot point this check at an empty contract). No state change happens on revert, so the
    ///         current operator is not revoked and cannot be replaced in the same batch.
    ///         M7: the previous official market loses OPERATOR_ROLE on staking in this same call (no bi-operator
    ///         window). Settle or migrate open jobs, and wait until every staker has left, before scheduling updateMarket.
    ///         If officialMarket was unset (not possible after this constructor) or this timelock is not staking
    ///         admin, the revoke is skipped rather than reverting the switch.
    function updateMarket(address newMarket) external {
        if (msg.sender != address(this)) revert TimelockUnauthorizedCaller(msg.sender);
        address old = officialMarket;
        if (newMarket == old || newMarket.code.length == 0) revert InvalidOfficialMarket(newMarket);
        IOfficialMarket n = IOfficialMarket(newMarket);
        address st;
        try n.staking() returns (address nst) {
            if (old != address(0) && nst != IOfficialMarket(old).staking()) revert InvalidOfficialMarket(newMarket);
            st = nst;
        } catch { revert InvalidOfficialMarket(newMarket); }
        try n.superToken() returns (address tk) {
            if (old != address(0) && tk != IOfficialMarket(old).superToken()) revert InvalidOfficialMarket(newMarket);
            // old == 0 (bootstrap): only require the view to succeed
        } catch { revert InvalidOfficialMarket(newMarket); }
        try n.hasRole(DEFAULT_ADMIN_ROLE, address(this)) returns (bool ok) { if (!ok) revert InvalidOfficialMarket(newMarket); }
        catch { revert InvalidOfficialMarket(newMarket); }
        // F1: existing stSUPER (locked or unlocked) must not become slashable by a market the stakers did not have
        // when they deposited. Checked on the staking both markets agree on, before any role change.
        uint256 staked = IStakingAccess(st).totalSupply();
        if (staked != 0) revert UpdateMarketWhileStaked(staked);
        emit OfficialMarketUpdated(old, newMarket);
        officialMarket = newMarket;
        // M7: drop OPERATOR_ROLE from the previous official market atomically (after the switch so H6 does
        // not apply even if a future path routed this through _execute). No-op if this timelock is not
        // staking admin or the old market does not hold the role. Constructor never leaves officialMarket
        // at address(0); the old==0 branch is defensive only.
        if (old != address(0) && old != newMarket && st != address(0)) {
            IStakingAccess s = IStakingAccess(st);
            if (s.hasRole(DEFAULT_ADMIN_ROLE, address(this)) && s.hasRole(OPERATOR_ROLE, old)) {
                s.revokeRole(OPERATOR_ROLE, old);
            }
        }
    }

    function isAllowedRoleRecipient(bytes32 role, address account) public view returns (bool) {
        if (role == DEFAULT_ADMIN_ROLE) return account == address(this);
        if (role == OPERATOR_ROLE) return account == officialMarket && account.code.length > 0;
        return account == safe;
    }

    /// @notice H6/M1: holders that this timelock must not `revokeRole` or `renounceRole`
    ///         (official operator, self as admin).
    function isProtectedRoleRevocation(bytes32 role, address account) public view returns (bool) {
        if (role == OPERATOR_ROLE && account == officialMarket) return true;
        if (role == DEFAULT_ADMIN_ROLE && account == address(this)) return true;
        return false;
    }

    function _execute(address target, uint256 value, bytes calldata data) internal override {
        if (data.length >= 68) {
            bytes4 sel = bytes4(data[:4]);
            if (sel == this.grantRole.selector) {
                (bytes32 role, address account) = abi.decode(data[4:68], (bytes32, address));
                if (!isAllowedRoleRecipient(role, account)) revert RoleRecipientNotAllowed(role, account);
            } else if (sel == this.revokeRole.selector || sel == this.renounceRole.selector) {
                // Same ABI shape: (bytes32 role, address account). For renounceRole the second arg is
                // callerConfirmation and AccessControl requires it == msg.sender (this timelock), so the
                // DEFAULT_ADMIN_ROLE / self arm is the live brick path; OPERATOR_ROLE / officialMarket is
                // also refused for consistency with revokeRole (would fail AccessControlBadConfirmation anyway).
                (bytes32 role, address account) = abi.decode(data[4:68], (bytes32, address));
                if (isProtectedRoleRevocation(role, account)) revert ProtectedRoleRevocation(role, account);
            }
        }
        super._execute(target, value, data);
    }

    /// @dev Returns the code hash of the guard installed on `s`; reverts unless `s` is a contract with
    ///      threshold >= 2, >= 2 owners and a guard contract installed.
    function _safeGuardCodehash(address s) internal view returns (bytes32 h) {
        if (s.code.length == 0) revert InvalidGovernanceSafe(s);
        IGovernanceSafe gs = IGovernanceSafe(s);
        if (gs.getThreshold() < 2 || gs.getOwners().length < 2) revert InvalidGovernanceSafe(s);
        address guard = address(uint160(uint256(bytes32(gs.getStorageAt(uint256(SAFE_GUARD_SLOT), 1)))));
        if (guard.code.length == 0) revert InvalidGovernanceSafe(s);
        h = guard.codehash;
    }
}
