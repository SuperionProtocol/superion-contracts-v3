// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "../v2/ISuperToken.sol";
import {MissionTerms} from "../terms/MissionTerms.sol";

interface IFeeMarket {
    function hasRole(bytes32 role, address account) external view returns (bool);
    function verifiers(address v) external view returns (uint256 bond, uint32 duties, uint32 indexPlus1, uint256 reserved);
    function terms() external view returns (MissionTerms);
    function fallbackTreasury() external view returns (address);
}

interface IStakingFees {
    function depositRewards(uint256 amount) external;
    function getPastVotes(address account, uint256 timepoint) external view returns (uint256);
    function getPastTotalSupply(uint256 timepoint) external view returns (uint256);
}

/// @notice Swap adapter (one per DEX). Must pull at most `amountIn` of `tokenIn` from msg.sender and send
///         the SUPER bought to `to`. The distributor re-checks every amount by balance difference.
interface IBuybackRouter {
    function swapExactInToSuper(address tokenIn, uint256 amountIn, uint256 minSuperOut, address to, uint256 deadline)
        external returns (uint256 superOut);
}

/**
 * @title SuperionFeeDistributor (LOCAL PROTOTYPE, decisions of 26 Nov 2026, NOT AUDITED)
 * @notice Receives the whole protocol fee of every mission paid to a provider and splits it with the
 *         mission's FROZEN shares (MissionTerms version bound at creation):
 *           treasury (company)  = treasuryShareBps of the fee  -> paid at once to the frozen treasury address;
 *                                  if that transfer fails it is credited instead (withdrawTreasury), never blocking
 *           verifiers           = verifierShareBps of the fee  -> epoch pool, ACTIVE checked-in verifiers, by bond
 *           burn                = burnShareBps of the fee      -> SUPER: burned now; other token: buyback reserve
 *           stakers             = the remainder (sum is always exactly 100 %)
 *                                  SUPER: staking.depositRewards (existing accumulator)
 *                                  other token: epoch pool, claim by stake (ERC20Votes checkpoints)
 *         Deployed just BEFORE the marketplace, at the marketplace's predicted address; the marketplace
 *         constructor checks `market() == address(this)` (immutable link both ways). Governance = the marketplace
 *         DEFAULT_ADMIN_ROLE holder (Timelock), same authority as MissionTerms. No upgrade, no owner.
 *
 *  Epochs: variable length, advanced lazily by any write (epoch e = [start_e, start_{e+1})). Weights and
 *  pools of an epoch can only change while it is the CURRENT epoch; claims only for PAST epochs. Hence the
 *  denominator of a past epoch is final, and the sum of floor(pool * w / total) never exceeds the pool.
 *
 *  Verifier activity (LIVENESS-2026-12-14, time-weighted check-in): a verifier must check in during the
 *  epoch and be registered and not suspended. Weight is the full bond when the check-in is in the first
 *  half of that epoch (so a check-in a few seconds after the boundary still matches the bond, and an
 *  early check-in is not diluted by the timestamp). A check-in in the second half is
 *  `bond * timeRemaining / epochSpan`. A last-block check-in is about `bond / span`, not a full share.
 *  Checking in again keeps the larger weight, so a later call cannot wipe an earlier one.
 *  The marketplace calls `suspendForMissedDuty` for a selected juror who never commits and is still
 *  registered after the duty penalty (LIVENESS-2026-12-14). It calls `onVerifierInactive` only when that
 *  verifier leaves the registry — a voluntary exit, or an automatic removal once a slash drops the bond
 *  under the minimum stake. That report clears the leaver's weight for the epoch that is still open,
 *  including when this notice, or an earlier fee-distributor write in the same transaction, is what
 *  closes that epoch. Check-in is refused for `inactivityEpochs` more epochs. A past epoch closed by
 *  a previous transaction stays frozen, and so does a just-closed epoch after a verifier claim for
 *  that same epoch in this transaction: the claim may already have paid against that denominator.
 *  Claim requires being registered in the marketplace AT CLAIM TIME (someone who left gets nothing).
 */
contract SuperionFeeDistributor is ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;
    uint8 public constant VERIFIERS = 0;
    uint8 public constant STAKERS = 1;

    address public immutable market;
    ISuperToken public immutable superToken;
    IStakingFees public immutable staking;

    // ---- governance parameters (bounded)
    uint256 public epochLength = 7 days;   // [1 hours, 30 days], applies from the next epoch
    uint256 public claimWindow = 12;       // epochs before unclaimed leftovers may be rolled over, [2, 104]
    uint256 public inactivityEpochs = 4;   // suspension after leaving the registry, [1, 52]
    address public keeper;                 // may run swapAndBurn (governance may also run it)
    IBuybackRouter public router;          // address(0) = swaps disabled, reserve just accumulates
    mapping(address => uint256) public minSuperPerUnit; // price floor: SUPER-wei per smallest token unit (1e18 scaled); 0 = swaps disabled

    // ---- epochs
    uint256 public currentEpoch;
    uint256 public currentEnd;
    mapping(uint256 => uint256) public epochStart;

    // ---- accounting (token => amount)
    struct Pool { uint256 amount; uint256 claimed; bool rolled; }
    mapping(uint8 => mapping(address => mapping(uint256 => Pool))) public pools; // kind => token => epoch
    mapping(uint8 => mapping(address => mapping(uint256 => mapping(address => bool)))) public hasClaimed;
    mapping(uint256 => mapping(address => uint256)) public checkedIn; // epoch => verifier => weight
    mapping(uint256 => uint256) public verifierWeight;               // epoch => total weight
    mapping(address => uint256) public suspendedUntil;               // first epoch where check-in is allowed again
    mapping(address => mapping(address => uint256)) public treasuryOwed; // token => treasury => amount
    mapping(address => uint256) public burnReserve;                  // non-SUPER token => amount
    /// Sum of everything this contract owes in `token` (pools not yet claimed or rolled + treasury credits + reserve).
    mapping(address => uint256) public liabilities;

    event FeeDistributed(uint256 indexed jobId, address indexed token, uint256 fee, uint256 toTreasury, uint256 toVerifiers, uint256 toStakers, uint256 toBurn, uint256 epoch);
    event TreasuryPaid(uint256 indexed jobId, address indexed treasury, uint256 amount);
    event TreasuryCredited(uint256 indexed jobId, address indexed treasury, uint256 amount);
    event TreasuryWithdrawn(address indexed token, address indexed treasury, uint256 amount);
    event CheckedIn(address indexed verifier, uint256 indexed epoch, uint256 weight);
    event VerifierSuspended(address indexed verifier, uint256 indexed epoch, uint256 until);
    event Claimed(uint8 indexed kind, address indexed token, uint256 indexed epoch, address account, uint256 amount);
    event RolledOver(uint8 indexed kind, address indexed token, uint256 indexed fromEpoch, uint256 toEpoch, uint256 amount);
    event BurnReserveAdded(address indexed token, uint256 amount);
    event BoughtBackAndBurned(address indexed token, uint256 amountIn, uint256 superBurned);
    event Burned(uint256 amount);
    event EpochAdvanced(uint256 indexed epoch, uint256 start);
    event ParamsSet(uint256 epochLength, uint256 claimWindow, uint256 inactivityEpochs);
    event BuybackConfigSet(address keeper, address router);
    event MinSuperPerUnitSet(address indexed token, uint256 value);

    error OnlyMarket();
    error NotAllowed();
    error InvalidParams();
    error TooEarly();
    error NothingToClaim();
    error Slippage();
    error Expired();

    modifier onlyMarket() { if (msg.sender != market) revert OnlyMarket(); _; }
    modifier onlyAdmin() { if (!IFeeMarket(market).hasRole(bytes32(0), msg.sender)) revert NotAllowed(); _; }

    constructor(address _market, address _superToken, address _staking) {
        if (_market == address(0) || _superToken == address(0) || _staking == address(0)) revert InvalidParams();
        market = _market;
        superToken = ISuperToken(_superToken);
        staking = IStakingFees(_staking);
        epochStart[0] = block.timestamp;
        currentEnd = block.timestamp + epochLength;
    }

    // ------------------------------------------------------------------ epochs
    /// @dev One step only: after a long idle period the epoch simply lasted longer. No loop.
    ///      Transient slot 0 records that this transaction closed an epoch. A verifier claim records
    ///      the claimed epoch in its own transient slot. Both are cleared between transactions.
    function _advance() internal returns (uint256 e) {
        e = currentEpoch;
        if (block.timestamp >= currentEnd) {
            e += 1;
            currentEpoch = e;
            epochStart[e] = block.timestamp;
            currentEnd = block.timestamp + epochLength;
            assembly { tstore(0, 1) }
            emit EpochAdvanced(e, block.timestamp);
        }
    }

    function poke() external returns (uint256) { return _advance(); }

    // ------------------------------------------------------------------ inflows (marketplace only)
    /// @notice Called by the marketplace right after transferring exactly `fee` of `token` here.
    function distribute(uint256 jobId, address token, uint256 fee, address treasury)
        external onlyMarket nonReentrant returns (uint256 burned, uint256 toStakers)
    {
        uint256 e = _advance();
        MissionTerms.Params memory p = IFeeMarket(market).terms().termsOf(jobId);
        // Previous V3 rule kept: zero frozen treasury => SUPER share to stakers; other token => fallbackTreasury (admin).
        if (treasury == address(0) && token != address(superToken)) treasury = IFeeMarket(market).fallbackTreasury();
        uint256 toT = treasury == address(0) ? 0 : (fee * p.treasuryShareBps) / BPS;
        uint256 toV = (fee * p.verifierShareBps) / BPS;
        uint256 toB = (fee * p.burnShareBps) / BPS;
        uint256 toS = fee - toT - toV - toB; // remainder (incl. rounding dust and a zero-treasury share) to stakers
        uint256 owed = toV;
        if (toV > 0) pools[VERIFIERS][token][e].amount += toV;
        // Push first (previous behaviour); a reverting/blacklisted treasury only turns it into a credit.
        if (toT > 0) {
            if (IERC20(token).trySafeTransfer(treasury, toT)) emit TreasuryPaid(jobId, treasury, toT);
            else { treasuryOwed[token][treasury] += toT; owed += toT; emit TreasuryCredited(jobId, treasury, toT); }
        }
        if (token == address(superToken)) {
            liabilities[token] += owed;
            _burnSuper(toB);
            if (toS > 0) {
                IERC20(token).forceApprove(address(staking), toS);
                staking.depositRewards(toS);
            }
        } else {
            if (toB > 0) burnReserve[token] += toB;
            if (toS > 0) pools[STAKERS][token][e].amount += toS;
            liabilities[token] += owed + toB + toS;
        }
        emit FeeDistributed(jobId, token, fee, toT, toV, toS, toB, e);
        return (token == address(superToken) ? toB : 0, toS);
    }

    /// @notice Payment-token amounts the marketplace would otherwise burn (dispute bond leftovers).
    function addBurnReserve(address token, uint256 amount) external onlyMarket {
        if (token == address(superToken)) revert InvalidParams();
        burnReserve[token] += amount;
        liabilities[token] += amount;
        emit BurnReserveAdded(token, amount);
    }

    /// @notice Called by the marketplace when a verifier leaves the registry: voluntary `exitVerifier`, or
    ///         automatic removal after a slash drops the bond under the minimum stake. A missed reveal is not
    ///         reported here. Never reverts for the market. Clears the leaver's weight on the current epoch
    ///         and, when this transaction closed the previous epoch and no verifier claim for that same
    ///         epoch has paid yet, clears that just-closed epoch too. No check-in before
    ///         epoch e + 1 + inactivityEpochs (so "exit, keep the capital elsewhere, come back to claim" does not pay).
    function onVerifierInactive(address v) external onlyMarket {
        _clearVerifierWeight(currentEpoch, v);
        uint256 advanced;
        uint256 claimedPrev;
        if (currentEpoch > 0) {
            uint256 prev = currentEpoch - 1;
            bytes32 slot = keccak256(abi.encode(uint256(1), prev));
            assembly {
                advanced := tload(0)
                claimedPrev := tload(slot)
            }
            if (advanced != 0 && claimedPrev == 0) _clearVerifierWeight(prev, v);
        }
        uint256 e = _advance();
        uint256 until = e + 1 + inactivityEpochs;
        suspendedUntil[v] = until;
        emit VerifierSuspended(v, e, until);
    }

    function _clearVerifierWeight(uint256 e, address v) internal {
        uint256 w = checkedIn[e][v];
        if (w > 0) { checkedIn[e][v] = 0; verifierWeight[e] -= w; }
    }

    /// @notice LIVENESS-2026-12-14: a selected juror who never committed, and who is still registered after
    ///         the duty penalty (the bond stayed at or above the minimum). Does not zero an already recorded
    ///         weight for this epoch. Refuses check-in until epoch e + 1 + inactivityEpochs.
    function suspendForMissedDuty(address v) external onlyMarket {
        uint256 e = _advance();
        uint256 until = e + 1 + inactivityEpochs;
        if (suspendedUntil[v] >= until) return;
        suspendedUntil[v] = until;
        emit VerifierSuspended(v, e, until);
    }

    // ------------------------------------------------------------------ verifiers
    /// @notice Time-weighted epoch weight. First half of the epoch: the full bond. Second half:
    ///         `bond * secondsLeft / epochSpan`. A repeat call keeps the larger of the two weights.
    function checkIn() external nonReentrant returns (uint256 weight) {
        uint256 e = _advance();
        if (suspendedUntil[msg.sender] > e) revert NotAllowed();
        (uint256 bond,, uint32 idx,) = IFeeMarket(market).verifiers(msg.sender);
        if (idx == 0 || bond == 0) revert NotAllowed();
        uint256 start = epochStart[e];
        uint256 end = currentEnd;
        uint256 span = end > start ? end - start : 1;
        uint256 elapsed = block.timestamp > start ? block.timestamp - start : 0;
        if (elapsed * 2 <= span) weight = bond;
        else {
            uint256 remain = end > block.timestamp ? end - block.timestamp : 0;
            weight = (bond * remain) / span;
        }
        uint256 old = checkedIn[e][msg.sender];
        if (weight > old) {
            checkedIn[e][msg.sender] = weight;
            verifierWeight[e] = verifierWeight[e] - old + weight;
        } else {
            weight = old;
        }
        emit CheckedIn(msg.sender, e, weight);
        return weight;
    }

    function verifierClaimable(address token, uint256 e, address v) public view returns (uint256) {
        Pool storage pl = pools[VERIFIERS][token][e];
        uint256 tw = verifierWeight[e];
        if (e >= currentEpoch || pl.rolled || hasClaimed[VERIFIERS][token][e][v] || tw == 0) return 0;
        (, , uint32 idx,) = IFeeMarket(market).verifiers(v);
        if (idx == 0) return 0;
        return (pl.amount * checkedIn[e][v]) / tw;
    }

    // ------------------------------------------------------------------ stakers (non-SUPER tokens)
    function _stakerSnapshot(uint256 e) internal view returns (uint256 tStart, uint256 tEnd) {
        tStart = epochStart[e];
        tEnd = epochStart[e + 1] - 1;
    }

    /// @dev Weight = min(votes at epoch start, votes at epoch end): must have staked during the WHOLE epoch.
    ///      Sum of weights <= sum of votes at start <= total supply at start = denominator.
    function stakerClaimable(address token, uint256 e, address account) public view returns (uint256) {
        Pool storage pl = pools[STAKERS][token][e];
        if (e >= currentEpoch || pl.rolled || hasClaimed[STAKERS][token][e][account] || pl.amount == 0) return 0;
        (uint256 tS, uint256 tE) = _stakerSnapshot(e);
        uint256 total = staking.getPastTotalSupply(tS);
        if (total == 0) return 0;
        uint256 a = staking.getPastVotes(account, tS);
        uint256 b = staking.getPastVotes(account, tE);
        return (pl.amount * (a < b ? a : b)) / total;
    }

    // ------------------------------------------------------------------ claims (pull)
    function claim(uint8 kind, address token, uint256 e) external nonReentrant returns (uint256 amount) {
        _advance();
        if (kind > STAKERS || (kind == STAKERS && token == address(superToken))) revert InvalidParams();
        amount = kind == VERIFIERS ? verifierClaimable(token, e, msg.sender) : stakerClaimable(token, e, msg.sender);
        if (amount == 0) revert NothingToClaim();
        hasClaimed[kind][token][e][msg.sender] = true;
        pools[kind][token][e].claimed += amount;
        if (kind == VERIFIERS) {
            bytes32 slot = keccak256(abi.encode(uint256(1), e));
            assembly { tstore(slot, 1) }
        }
        liabilities[token] -= amount;
        IERC20(token).safeTransfer(msg.sender, amount);
        emit Claimed(kind, token, e, msg.sender, amount);
    }

    /// @notice Permissionless: moves what is left of a past epoch pool into the current epoch pool, when nobody
    ///         can claim it (no weight) or after the claim window. Claims for that epoch then stop.
    function rollover(uint8 kind, address token, uint256 e) external nonReentrant returns (uint256 left) {
        uint256 cur = _advance();
        if (kind > STAKERS) revert InvalidParams();
        Pool storage pl = pools[kind][token][e];
        if (e >= cur || pl.rolled) revert TooEarly();
        bool noWeight;
        if (kind == VERIFIERS) noWeight = verifierWeight[e] == 0;
        else { (uint256 tS,) = _stakerSnapshot(e); noWeight = staking.getPastTotalSupply(tS) == 0; }
        if (!noWeight && cur <= e + claimWindow) revert TooEarly();
        pl.rolled = true;
        left = pl.amount - pl.claimed;
        pools[kind][token][cur].amount += left;
        emit RolledOver(kind, token, e, cur, left);
    }

    /// @notice Permissionless: pays a treasury its credited share (pull pattern: a reverting treasury cannot block missions).
    function withdrawTreasury(address token, address treasury) external nonReentrant returns (uint256 amount) {
        amount = treasuryOwed[token][treasury];
        if (amount == 0) revert NothingToClaim();
        treasuryOwed[token][treasury] = 0;
        liabilities[token] -= amount;
        IERC20(token).safeTransfer(treasury, amount);
        emit TreasuryWithdrawn(token, treasury, amount);
    }

    // ------------------------------------------------------------------ buyback and burn
    /// @notice Keeper/governance only. Sells `amountIn` of the reserve for SUPER and burns ALL SUPER received.
    ///         Protections: caller minimum, governance price floor, deadline, exact allowance (the router can
    ///         never take more than amountIn), allowance reset, nonReentrant, and no balance read before the
    ///         external call: at rest this contract's SUPER balance equals liabilities[SUPER] (tested invariant),
    ///         so everything above it after the swap is what was received. With no router or no floor, nothing can be sold.
    function swapAndBurn(address token, uint256 amountIn, uint256 minSuperOut, uint256 deadline)
        external nonReentrant returns (uint256 burned)
    {
        if (msg.sender != keeper && !IFeeMarket(market).hasRole(bytes32(0), msg.sender)) revert NotAllowed();
        IBuybackRouter r = router;
        uint256 floorRate = minSuperPerUnit[token];
        if (address(r) == address(0) || floorRate == 0 || token == address(superToken)) revert InvalidParams();
        if (block.timestamp > deadline) revert Expired();
        if (amountIn == 0 || amountIn > burnReserve[token]) revert InvalidParams();
        uint256 floorOut = (amountIn * floorRate) / 1e18;
        if (minSuperOut < floorOut) minSuperOut = floorOut;

        burnReserve[token] -= amountIn;
        liabilities[token] -= amountIn;
        IERC20(token).forceApprove(address(r), amountIn);
        r.swapExactInToSuper(token, amountIn, minSuperOut, address(this), deadline);
        uint256 unspent = IERC20(token).allowance(address(this), address(r));
        IERC20(token).forceApprove(address(r), 0);
        if (unspent > 0) { burnReserve[token] += unspent; liabilities[token] += unspent; }
        burned = IERC20(address(superToken)).balanceOf(address(this)) - liabilities[address(superToken)];
        if (burned < minSuperOut || burned == 0) revert Slippage();
        _burnSuper(burned);
        emit BoughtBackAndBurned(token, amountIn - unspent, burned);
    }

    function _burnSuper(uint256 amount) internal {
        if (amount > 0) {
            superToken.burn(amount);
            emit Burned(amount);
        }
    }

    // ------------------------------------------------------------------ governance (bounded)
    function setParams(uint256 _epochLength, uint256 _claimWindow, uint256 _inactivityEpochs) external onlyAdmin {
        if (_epochLength < 1 hours || _epochLength > 30 days) revert InvalidParams();
        if (_claimWindow < 2 || _claimWindow > 104) revert InvalidParams();
        if (_inactivityEpochs < 1 || _inactivityEpochs > 52) revert InvalidParams();
        epochLength = _epochLength;
        claimWindow = _claimWindow;
        inactivityEpochs = _inactivityEpochs;
        emit ParamsSet(_epochLength, _claimWindow, _inactivityEpochs);
    }

    function setBuyback(address _keeper, address _router) external onlyAdmin {
        if (_router != address(0) && _router.code.length == 0) revert InvalidParams();
        keeper = _keeper;
        router = IBuybackRouter(_router);
        emit BuybackConfigSet(_keeper, _router);
    }

    function setMinSuperPerUnit(address token, uint256 value) external onlyAdmin {
        if (token == address(superToken)) revert InvalidParams();
        minSuperPerUnit[token] = value;
        emit MinSuperPerUnitSet(token, value);
    }
}
