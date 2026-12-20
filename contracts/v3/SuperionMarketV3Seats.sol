// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {MarketV3Base, IStakingV3} from "./MarketV3Base.sol";
import {FrozenVrfDraw} from "../vrf/FrozenVrfDraw.sol";
import {MissionTerms} from "../terms/MissionTerms.sol";
import {ISuperToken} from "../v2/ISuperToken.sol";

interface IFeeHook {
    function onVerifierInactive(address v) external;
    function suspendForMissedDuty(address v) external;
}

interface IFeeSplit {
    function distribute(uint256 jobId, address token, uint256 fee, address treasury) external returns (uint256 burned, uint256 toStakers);
    function addBurnReserve(address token, uint256 amount) external;
}

interface IMarketLinks {
    function drawEngine() external view returns (FrozenVrfDraw);
    function terms() external view returns (MissionTerms);
    function staking() external view returns (IStakingV3);
    function superToken() external view returns (address);
    function feeDistributor() external view returns (IFeeHook);
    function hasRole(bytes32 role, address account) external view returns (bool);
}

/// @title SuperionMarketV3Seats (ABSENT-VERIFIER-2026-11-29, LOCAL PROTOTYPE, NOT AUDITED)
/// @notice Code module of SuperionJobMarketplaceV3, created by the market constructor and reached ONLY through
///         DELEGATECALL from the market (drawCommittee, replaceAbsent, seatReplacement), because the market alone
///         would exceed the EIP-170 code size limit. It runs on the MARKET storage and reads the market immutable links (engine, terms,
///         staking) from the market itself. Direct calls revert (onlyDelegated). No owner, no setter, no token custody, no upgrade path.
/// @dev STORAGE MIRROR: the state variables below reproduce the market storage layout slot by slot (market =
///      AccessControl, ReentrancyGuard (ERC-7201 namespaced slot, same in both), Pausable, MarketV3Base). They are
///      internal here so this module stays small (no public getters). test/verifier-absent-replace.test.js compares
///      both layouts from the compiler output and fails on any difference.
contract SuperionMarketV3Seats is ReentrancyGuard {
    using SafeERC20 for IERC20;
    // ---- storage mirror (DO NOT REORDER; must equal SuperionJobMarketplaceV3 storage layout)
    mapping(bytes32 => uint256) private __roles;       // AccessControl._roles (slot 0)
    bool internal __paused;                            // Pausable._paused (slot 1, offset 0)
    address private __treasury;                        // treasury (slot 1, offset 1)
    uint256 private __nextJobId;
    mapping(uint256 => MarketV3Base.Job) internal jobs;
    mapping(uint256 => address) private __jobPaymentToken;
    mapping(uint256 => uint256) private __jobSuperBudget;
    mapping(address => MarketV3Base.TokenConfig) internal __paymentTokens;
    mapping(uint256 => MarketV3Base.Dispute) internal disputes;
    mapping(uint256 => mapping(uint256 => MarketV3Base.Round)) internal rounds;
    mapping(uint256 => mapping(uint256 => address[])) internal _committees;
    mapping(uint256 => mapping(address => uint8)) internal memberVote;
    mapping(uint256 => mapping(address => uint8)) internal memberRound;
    mapping(uint256 => mapping(address => bytes32)) private __voteCommits;
    mapping(address => MarketV3Base.VerifierInfo) internal verifiers;
    address[] internal verifierList;
    uint256 internal __totalVerifierBond;
    uint256 internal _clockAnchor;
    mapping(uint256 => uint256) internal _protectedDeadline;
    mapping(uint256 => uint256) private __bondRate;
    mapping(uint256 => mapping(address => uint64)) internal seatDeadline;
    mapping(uint256 => MarketV3Base.Replacement) internal replacements;
    mapping(uint256 => mapping(uint256 => uint8)) internal replacementsUsed;
    // FREEZE-2026-12-01 (appended, same order as MarketV3Base)
    uint64 internal pauseEpisodeStart;
    uint64 internal lastUnpause;
    mapping(address => mapping(address => uint256)) internal pendingWithdrawals;
    mapping(uint256 => uint256) internal arbitrationSince;
    mapping(uint256 => uint64) internal assignedAt; // ASSIGN-GRIEF-2026-12-14 (same slot as the market)

    address private immutable _self;
    /// Identity constant checked by the market constructor.
    bytes32 public constant SEATS_MODULE_ID = keccak256("SUPERION_MARKET_V3_SEATS_V1");
    /// FREEZE-2026-12-01 protections (constants: no setter, no governance lever).
    uint256 public constant MAX_PAUSE_DURATION = 14 days; // max wall-clock length of a pause episode; then anyone may unpause
    uint256 public constant PAUSE_COOLDOWN = 2 days;      // continuous unpaused time that closes an episode (user grace window)
    uint256 public constant ARBITER_TIMEOUT = 30 days;    // ACTIVE time in Phase.Arbitration before the safety exit opens
    /// Audit Cursor H3 (2026-12-01): cap on SUPER-per-payment-token-unit. A `constant` takes no storage slot (M5).
    /// 1e24 is far above realistic USDC(6)→SUPER(18) rates (1e12 at 1:1, 1e15 at 1 USDC=1000 SUPER, 1e18 at 1 USDC=1e6 SUPER)
    /// while keeping feesFromBond * r well below 2^256-1 for any budget/bond reachable with finite verifier stake.
    uint256 public constant MAX_SUPER_PER_UNIT = 1e24;
    bytes32 internal constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    uint256 internal constant BPS = 10_000;
    /// ASSIGN-GRIEF-2026-12-14: after this long with no delivery, the creator may end the assignment.
    uint256 public constant ASSIGN_GRACE = 1 days;

    // Same signatures as the market's events/errors (identical topics/selectors; logged/reverted at the market address).
    event CommitteeSelected(uint256 indexed jobId, address[] committee, uint256 voteCommitDeadline, uint256 voteRevealDeadline);
    event ReplacementRequested(uint256 indexed jobId, uint256 round, uint256 seat, address indexed absent, uint256 drawKey);
    event VerifierReplaced(uint256 indexed jobId, uint256 round, address indexed absent, address indexed replacement, uint256 responseDeadline);
    error InvalidParams();
    error InvalidState();
    error NotAllowed();
    error TooEarly();
    error TooLate();
    error NotEnoughVerifiers();
    error JobTooLarge();
    error ReplacementLimit();
    error EnforcedPause(); // same selector as OpenZeppelin Pausable
    error ExpectedPause(); // same selector as OpenZeppelin Pausable
    error AccessControlUnauthorizedAccount(address account, bytes32 neededRole); // same selector as OpenZeppelin
    error PauseCooldown();
    error NothingToWithdraw();
    error StakeReserved();
    event PaymentTokenUpdated(address indexed token, bool allowed, uint256 maxBudget, uint256 superPerUnit);
    event VerifierExited(address indexed verifier, uint256 bondReleased);
    event Paused(address account);   // same topic as OpenZeppelin Pausable
    event Unpaused(address account); // same topic as OpenZeppelin Pausable
    event PauseExpired(address indexed caller, uint256 episodeStart);
    event PaymentDeferred(address indexed token, address indexed account, uint256 amount);
    event Withdrawn(address indexed token, address indexed account, uint256 amount);
    event ArbiterTimedOut(uint256 indexed jobId, uint256 round, bool roundZeroOutcomeApplied);
    event VerifierFeePaid(uint256 indexed jobId, address indexed verifier, uint256 amount);
    event VerifierAbsent(uint256 indexed jobId, address indexed verifier);
    event JobFinalized(uint256 indexed jobId, address indexed provider, uint256 payout, uint256 fee, uint256 burned, uint256 toStakers);
    event JobAssigned(uint256 indexed jobId, address indexed provider, uint256 lockedStake);
    event JobRefunded(uint256 indexed jobId, address indexed creator, uint256 amount);
    event JobReopened(uint256 indexed jobId);
    event ProviderSlashed(uint256 indexed jobId, address indexed provider, uint256 amount, uint256 burned);
    event VerifierPenalized(uint256 indexed jobId, address indexed verifier, uint256 amount);
    event Burned(uint256 amount);

    constructor() { _self = address(this); }
    // Under DELEGATECALL address(this) is the market: its immutable links are read from the market itself, so the module
    // has no address of its own to configure and cannot point anywhere else.
    function _drawEngine() internal view returns (FrozenVrfDraw) { return IMarketLinks(address(this)).drawEngine(); }
    function _termsC() internal view returns (MissionTerms) { return IMarketLinks(address(this)).terms(); }
    function _stakingC() internal view returns (IStakingV3) { return IMarketLinks(address(this)).staking(); }
    modifier onlyDelegated() { if (address(this) == _self) revert NotAllowed(); _; }
    modifier whenNotPaused() { if (__paused) revert EnforcedPause(); _; }

    /// @notice Permissionless selection from the immutable snapshot and single VRF result.
    /// An unavailable chosen address NEVER causes substitution or a new randomness request.
    function drawCommittee(uint256 jobId) external onlyDelegated nonReentrant {
        MarketV3Base.Job storage j = jobs[jobId]; MarketV3Base.Dispute storage d = disputes[jobId];
        if (j.status != MarketV3Base.Status.Disputed || d.phase != MarketV3Base.Phase.Draw) revert InvalidState();
        if (_activeTimestamp() > _protectedDeadline[jobId]) revert TooLate();
        (FrozenVrfDraw.State state, uint256 count, uint256 size,,,) = _drawEngine().status(jobId,d.round);
        if (count < size || state == FrozenVrfDraw.State.Failed) revert NotEnoughVerifiers();
        if (state != FrozenVrfDraw.State.Ready) revert TooEarly();
        (address[] memory selected,uint256[] memory coverage,uint32 cw,uint32 rw) = _drawEngine().pick(jobId,d.round);
        address[] storage committee = _committees[jobId][d.round];
        uint256 t0=_activeTimestamp(); uint256 sd=t0+_resp(jobId);
        for(uint256 i;i<selected.length;++i){
            committee.push(_seat(jobId,d,selected[i],coverage[i],sd)); // pick() released the frozen hold in this same tx
        }
        // Vote clocks run on the pause-aware ACTIVE clock (= Unix time if no pause ever happened): they freeze while
        // paused, so no juror is slashed for time spent in a pause (N4).
        MarketV3Base.Round storage rd=rounds[jobId][d.round];
        rd.commitDeadline=uint64(t0+cw);rd.revealDeadline=uint64(t0+cw+rw);
        j.disputeDeadline=rd.revealDeadline;d.phase=MarketV3Base.Phase.Voting;
        emit CommitteeSelected(jobId,selected,rd.commitDeadline,rd.revealDeadline);
    }

    /// Seats `v` (drawn from a Ready frozen draw whose hold pick() just released) on the current round of `jobId`.
    function _seat(uint256 jobId, MarketV3Base.Dispute storage d, address v, uint256 cov, uint256 deadline) internal returns (address) {
            MarketV3Base.VerifierInfo storage info=verifiers[v];
            uint256 locked=_stakingC().lockedStake(v);
            // THREE-LIMITS FIX (2): the seat's penalty was held atomically with the public result and every deserved slash
            // elsewhere is paid from THAT seat's own released reservation, so the drawn juror stays seatable even if slashed
            // (or dropped from the registry) meanwhile. Only a broken invariant / inconsistent staking can still refuse.
            // `coverage[i] == 0` is an unreachable defensive assertion (a zero-weight entry can never be drawn); keeping the
            // frozen weight read here measurably keeps the market ~1.1 KB smaller with runs=1 (see NOTES-TROIS-LIMITES-FR.md).
            if(info.bond < _held(v) + d.penalty || locked < info.bond || _stakingC().balanceOf(v) < locked || cov == 0) revert NotEnoughVerifiers();
            memberVote[jobId][v]=1; memberRound[jobId][v]=uint8(d.round+1); info.duties+=1; info.reserved+=d.penalty;
            seatDeadline[jobId][v]=uint64(deadline);
            return v;
    }

    // ------------------------------------------------------------------ absent juror replacement (ABSENT-VERIFIER-2026-11-29)
    /// @notice Permissionless. The juror on `seat` of the current round did not commit before its response deadline:
    ///         a replacement is drawn with VRF (same frozen-snapshot engine, size 1) among eligible verifiers who never
    ///         sat on this job, parties excluded. The absent juror is NOT penalized. Only while no vote can be revealed
    ///         yet (before the round's commit deadline), so the newcomer votes as secretly as the others.
    ///         The commit/reveal deadlines are pushed back if needed so the newcomer gets a full response window.
    ///         At most committee-size requests per round; one pending at a time; an expired pending one may be retried.
    function replaceAbsent(uint256 jobId, uint256 seat) external onlyDelegated nonReentrant whenNotPaused {
        MarketV3Base.Dispute storage d = disputes[jobId];
        if (jobs[jobId].status != MarketV3Base.Status.Disputed || d.phase != MarketV3Base.Phase.Voting) revert InvalidState();
        uint256 r = d.round;
        address[] storage c = _committees[jobId][r];
        if (seat >= c.length) revert InvalidParams();
        address v = c[seat];
        if (memberVote[jobId][v] != 1) revert NotAllowed(); // committed or voted: not absent
        uint256 t = _activeTimestamp();
        if (t <= seatDeadline[jobId][v]) revert TooEarly();
        MarketV3Base.Round storage rd = rounds[jobId][r];
        if (t > rd.commitDeadline) revert TooLate();
        MarketV3Base.Replacement storage p = replacements[jobId];
        if (p.fillBy != 0 && t <= p.fillBy) revert InvalidState(); // one replacement at a time
        uint256 expiredKey = p.fillBy != 0 ? p.key : 0;            // expired pending draw (never delivered / never seated)
        if (replacementsUsed[jobId][r] >= c.length) revert ReplacementLimit();
        uint256 key = 2 + replacementsUsed[jobId][0] + replacementsUsed[jobId][1]; // fits uint16: <= 2 + 2 * 15
        replacementsUsed[jobId][r] += 1;
        uint256 resp = _resp(jobId);
        p.fillBy = uint64(t + resp); p.seat = uint8(seat); p.key = uint16(key);
        uint256 cd = t + 2 * resp; // fillBy + a full response window for the newcomer
        if (cd > rd.commitDeadline) {
            rd.revealDeadline += uint64(cd - rd.commitDeadline);
            rd.commitDeadline = uint64(cd);
            jobs[jobId].disputeDeadline = rd.revealDeadline;
        }
        if (expiredKey != 0) _drawEngine().close(jobId, expiredKey); // release its locks (after all state changes)
        (,,,, uint256 minStake) = _termsC().drawRule(jobId, r);
        (address[] memory list, uint256[] memory weights, uint256 count,) = _eligible(jobId, d.challenger, true, minStake, d.penalty);
        _drawEngine().open(jobId, key, list, weights, count, 1, 0, 0, d.penalty);
        (FrozenVrfDraw.State state,,,,,) = _drawEngine().status(jobId, key);
        if (state == FrozenVrfDraw.State.Failed) revert NotEnoughVerifiers(); // pool exhausted / request refused: nothing changes
        emit ReplacementRequested(jobId, r, seat, v, key);
    }

    /// @notice Permissionless: seats the replacement once its VRF result is public, before fillBy.
    ///         The absent juror leaves the committee: its seat reservation is released, it gets no fee and no penalty.
    function seatReplacement(uint256 jobId) external onlyDelegated nonReentrant {
        MarketV3Base.Dispute storage d = disputes[jobId];
        if (jobs[jobId].status != MarketV3Base.Status.Disputed || d.phase != MarketV3Base.Phase.Voting) revert InvalidState();
        MarketV3Base.Replacement storage p = replacements[jobId];
        if (p.fillBy == 0) revert InvalidState();
        uint256 t = _activeTimestamp();
        if (t > p.fillBy) revert TooLate();
        (FrozenVrfDraw.State state,,,,,) = _drawEngine().status(jobId, p.key);
        if (state == FrozenVrfDraw.State.Failed) revert NotEnoughVerifiers();
        if (state != FrozenVrfDraw.State.Ready) revert TooEarly();
        p.fillBy = 0;
        (address[] memory sel, uint256[] memory cov,,) = _drawEngine().pick(jobId, p.key);
        uint256 r = d.round;
        address[] storage c = _committees[jobId][r];
        address old = c[p.seat];
        MarketV3Base.VerifierInfo storage oi = verifiers[old];
        oi.duties -= 1; oi.reserved -= d.penalty; // absent juror: duty closed without penalty
        memberVote[jobId][old] = 5;
        uint256 sd = t + _resp(jobId);
        c[p.seat] = _seat(jobId, d, sel[0], cov[0], sd);
        emit VerifierReplaced(jobId, r, old, sel[0], sd);
    }

    // ------------------------------------------------------------------ FREEZE-2026-12-01: bodies moved from the market (EIP-170)
    /// @notice Same as before in the market: DEFAULT_ADMIN_ROLE (Timelock) only.
    ///         Audit Cursor H2 (2026-12-02): cannot allowlist an EOA / address with empty bytecode
    ///         (`token.code.length == 0` → InvalidParams). No new state variable (M5 / DELEGATECALL mirror intact).
    ///         Disabling a previously allowed ERC-20 (`allowed == false`) still works.
    function setPaymentToken(address token, bool allowed, uint256 maxBudget, uint256 superPerUnit) external onlyDelegated {
        if (!IMarketLinks(address(this)).hasRole(bytes32(0), msg.sender)) revert AccessControlUnauthorizedAccount(msg.sender, bytes32(0));
        if (token == address(0) || token.code.length == 0 || token == IMarketLinks(address(this)).superToken()) revert InvalidParams();
        if (allowed && (maxBudget == 0 || superPerUnit == 0 || superPerUnit > MAX_SUPER_PER_UNIT)) revert InvalidParams();
        __paymentTokens[token] = MarketV3Base.TokenConfig(allowed, maxBudget, superPerUnit);
        emit PaymentTokenUpdated(token, allowed, maxBudget, superPerUnit);
    }

    /// @notice Same as before in the market.
    ///         Notifies the fee module only when this call is the registry exit. A slash that already removed
    ///         the verifier notified it then; unlocking the residual bond later must not start a new ban.
    function exitVerifier() external onlyDelegated nonReentrant {
        MarketV3Base.VerifierInfo storage v = verifiers[msg.sender];
        // A frozen candidate, a selected or a seated juror can neither leave the list nor recover its bond.
        if (_held(msg.sender) != 0 || _drawEngine().candidacy(msg.sender) != 0) revert StakeReserved();
        bool listed = v.indexPlus1 != 0;
        if (listed) _removeFromList(msg.sender);
        uint256 released;
        if (v.duties == 0 && v.bond > 0) {
            released = v.bond;
            v.bond = 0;
            _stakingC().unlock(msg.sender, released);
        }
        if (listed) IMarketLinks(address(this)).feeDistributor().onVerifierInactive(msg.sender); // after all state changes
        emit VerifierExited(msg.sender, released);
    }

    function _removeFromList(address who) internal {
        MarketV3Base.VerifierInfo storage v = verifiers[who];
        uint256 idx = v.indexPlus1 - 1;
        uint256 last = verifierList.length - 1;
        if (idx != last) {
            address moved = verifierList[last];
            verifierList[idx] = moved;
            verifiers[moved].indexPlus1 = uint32(idx + 1);
        }
        verifierList.pop();
        v.indexPlus1 = 0;
        __totalVerifierBond -= v.bond;
    }

    // ------------------------------------------------------------------ FREEZE-2026-12-01: bounded pause
    /// @notice PAUSER_ROLE only (the market's AccessControl, read live). Refused while already paused (EnforcedPause).
    ///         A pause after >= PAUSE_COOLDOWN of unpaused time opens a NEW episode; an earlier one continues the current
    ///         episode and is refused (PauseCooldown) once that episode has reached MAX_PAUSE_DURATION. So unpausing for
    ///         a moment never resets the 14-day limit, and every full episode is followed by >= 2 days without pause.
    ///         Short pause/unpause cycles inside one episode keep working exactly as before (same clock-anchor flip).
    function pause() external onlyDelegated {
        _checkPauser();
        if (__paused) revert EnforcedPause();
        uint256 t = block.timestamp;
        if (t >= uint256(lastUnpause) + PAUSE_COOLDOWN) pauseEpisodeStart = uint64(t); // fresh episode
        else if (t >= uint256(pauseEpisodeStart) + MAX_PAUSE_DURATION) revert PauseCooldown(); // episode used up
        __paused = true;
        unchecked { _clockAnchor = t - _clockAnchor; } // the anchor never exceeds block.timestamp
        emit Paused(msg.sender);
    }

    function unpause() external onlyDelegated {
        _checkPauser();
        _unpauseNow();
    }

    /// @notice Permissionless once the current pause episode has lasted MAX_PAUSE_DURATION: no pause can lock funds forever.
    function unpauseIfExpired() external onlyDelegated {
        if (!__paused) revert ExpectedPause();
        if (block.timestamp < uint256(pauseEpisodeStart) + MAX_PAUSE_DURATION) revert TooEarly();
        emit PauseExpired(msg.sender, pauseEpisodeStart);
        _unpauseNow();
    }

    function _unpauseNow() internal {
        if (!__paused) revert ExpectedPause();
        __paused = false;
        lastUnpause = uint64(block.timestamp);
        unchecked { _clockAnchor = block.timestamp - _clockAnchor; }
        emit Unpaused(msg.sender);
    }

    function _checkPauser() internal view {
        if (!IMarketLinks(address(this)).hasRole(PAUSER_ROLE, msg.sender)) revert AccessControlUnauthorizedAccount(msg.sender, PAUSER_ROLE);
    }

    // ------------------------------------------------------------------ FREEZE-2026-12-01: pull withdrawals
    /// @notice Pays msg.sender what a direct transfer could not deliver. Always to msg.sender (never redirected): a
    ///         Circle-blacklisted address keeps its credit but cannot move it elsewhere. Allowed during a pause.
    function withdraw(address token) external onlyDelegated nonReentrant {
        uint256 amount = pendingWithdrawals[token][msg.sender];
        if (amount == 0) revert NothingToWithdraw();
        pendingWithdrawals[token][msg.sender] = 0;
        IERC20(token).safeTransfer(msg.sender, amount); // still blacklisted -> reverts, credit kept (state rolled back)
        emit Withdrawn(token, msg.sender, amount);
    }

    function _send(address token, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (!IERC20(token).trySafeTransfer(to, amount)) {
            pendingWithdrawals[token][to] += amount;
            emit PaymentDeferred(token, to, amount);
        }
    }

    // ------------------------------------------------------------------ ASSIGN-GRIEF-2026-12-14
    /// @notice Same ABI as the old market assignJob, plus two checks: the job must still be within the live
    ///         verifier-stake cap, and the assignment time is stored for releaseUndelivered.
    ///         SUPER jobs lock `providerStakeBps` of `jobSuperBudget` in SuperionStakingV2.
    ///         Other payment tokens pull the same bps of `j.budget` into escrow in that token (provider must approve).
    function assignJob(uint256 jobId) external onlyDelegated nonReentrant whenNotPaused {
        MarketV3Base.Job storage j = jobs[jobId];
        if (j.status != MarketV3Base.Status.Open || block.timestamp >= j.deadline) revert InvalidState();
        if (msg.sender == j.creator) revert NotAllowed();
        if (__jobSuperBudget[jobId] > _maxJobBudget()) revert JobTooLarge();
        address pt = __jobPaymentToken[jobId];
        address st = IMarketLinks(address(this)).superToken();
        uint256 lockAmt = pt == st
            ? _termsC().providerLock(jobId, __jobSuperBudget[jobId])
            : _termsC().providerLock(jobId, j.budget);
        j.provider = msg.sender;
        j.lockedStake = lockAmt;
        j.status = MarketV3Base.Status.Assigned;
        assignedAt[jobId] = uint64(block.timestamp);
        if (lockAmt > 0) {
            if (pt == st) _stakingC().lock(msg.sender, lockAmt);
            else {
                uint256 beforeBal = IERC20(pt).balanceOf(address(this));
                IERC20(pt).safeTransferFrom(msg.sender, address(this), lockAmt);
                if (IERC20(pt).balanceOf(address(this)) - beforeBal != lockAmt) revert InvalidParams();
            }
        }
        emit JobAssigned(jobId, msg.sender, lockAmt);
    }

    /// @notice Deadline passed with no delivery. Creator is refunded. The provider's locked stake is forfeited
    ///         (SUPER burned; other tokens sent to the fee-distributor buyback reserve), so waiting out the
    ///         deadline is not a way to avoid releaseUndelivered.
    function reclaimExpired(uint256 jobId) external onlyDelegated nonReentrant whenNotPaused {
        MarketV3Base.Job storage j = jobs[jobId];
        if (msg.sender != j.creator) revert NotAllowed();
        if (j.status != MarketV3Base.Status.Assigned || block.timestamp <= j.deadline) revert InvalidState();
        _endAssignment(jobId, j, true);
    }

    /// @notice After ASSIGN_GRACE with no delivery, the creator may take the escrow back (`refund`) or reopen
    ///         the job. The provider's locked stake is forfeited either way. A result already submitted is
    ///         Completed, so this does not apply.
    function releaseUndelivered(uint256 jobId, bool refund) external onlyDelegated nonReentrant whenNotPaused {
        MarketV3Base.Job storage j = jobs[jobId];
        if (msg.sender != j.creator) revert NotAllowed();
        if (j.status != MarketV3Base.Status.Assigned) revert InvalidState();
        if (block.timestamp < uint256(assignedAt[jobId]) + ASSIGN_GRACE) revert TooEarly();
        _endAssignment(jobId, j, refund);
    }

    function _maxJobBudget() internal view returns (uint256) {
        (, uint256 cap) = _termsC().registryRule();
        return (__totalVerifierBond * cap) / BPS;
    }

    /// @dev State first, then slash/burn and the refund transfer. `refund` false reopens the job.
    function _endAssignment(uint256 jobId, MarketV3Base.Job storage j, bool refund) internal {
        uint256 amt = j.lockedStake;
        address provider = j.provider;
        j.lockedStake = 0;
        uint256 budget;
        address creator;
        if (refund) {
            budget = j.budget;
            creator = j.creator;
            j.budget = 0;
            j.status = MarketV3Base.Status.Refunded;
        } else {
            j.provider = address(0);
            j.status = MarketV3Base.Status.Open;
        }
        if (amt > 0) _forfeitProviderStake(jobId, provider, amt);
        if (refund) {
            _send(__jobPaymentToken[jobId], creator, budget);
            emit JobRefunded(jobId, creator, budget);
        } else {
            emit JobReopened(jobId);
        }
    }

    // ------------------------------------------------------------------ FREEZE-2026-12-01 + F2 (2026-12-03): arbiter safety exit (round 0)
    /// @notice Reached through market.emergencyRelease when the dispute is in round 0 (the market itself settles an
    ///         appeal round with the round-0 jury outcome). ARBITER_TIMEOUT of active time after Phase.Arbitration began
    ///         with no arbiter decision.
    ///         F2: work was already delivered. A missing jury and a silent arbiter must not refund the creator.
    ///         The provider is paid like a normal finalize (budget minus the frozen fee), their stake is unlocked
    ///         and not slashed, revealing jurors are paid their vote fee, and the bond remainder goes to the provider.
    ///         LIVENESS-2026-12-14: a juror who committed and did not reveal pays noRevealPenaltyBps of the duty
    ///         penalty, and a selected juror who never committed pays noCommitPenaltyBps. Those penalties are
    ///         separate from who gets paid. Status -> Finalized.
    function emergencyRelease(uint256 jobId) external onlyDelegated nonReentrant whenNotPaused {
        MarketV3Base.Job storage j = jobs[jobId];
        MarketV3Base.Dispute storage d = disputes[jobId];
        if (j.status != MarketV3Base.Status.Disputed || d.phase != MarketV3Base.Phase.Arbitration || d.round != 0) revert InvalidState();
        if (_activeTimestamp() <= arbitrationSince[jobId] + ARBITER_TIMEOUT) revert TooEarly();
        d.phase = MarketV3Base.Phase.Done;
        address bt = __bondRate[jobId] == 0 ? IMarketLinks(address(this)).superToken() : __jobPaymentToken[jobId];
        uint256 penalty = d.penalty;
        uint256 fee = d.voteFee;
        uint256 potLeft = d.bond;
        d.bond = 0;
        address[] storage c = _committees[jobId][0];
        uint256 n = c.length;
        address[] memory paid = new address[](n);
        uint256[] memory amt = new uint256[](n);
        uint256[] memory penAmt = new uint256[](n);
        uint256 slashed;
        uint256 nr;
        uint256 nc;
        uint256 minStake;
        if (n > 0) {
            (minStake,) = _termsC().registryRule();
            nr = (penalty * _termsC().noRevealPenaltyBps(jobId)) / BPS;
            nc = (penalty * _termsC().noCommitPenaltyBps(jobId)) / BPS;
        }
        for (uint256 i = 0; i < n; ++i) {
            address v = c[i];
            MarketV3Base.VerifierInfo storage info = verifiers[v];
            info.duties -= 1;
            info.reserved -= penalty; // duty closed before any penalty (the reserve is the full duty penalty)
            uint8 mv = memberVote[jobId][v];
            if (mv >= 3) {
                uint256 pay = fee < potLeft ? fee : potLeft;
                potLeft -= pay;
                paid[i] = v; amt[i] = pay;
            } else {
                uint256 pen = mv == 2 ? nr : (mv == 1 ? nc : 0);
                if (pen > info.bond) pen = info.bond;
                if (pen > 0) {
                    info.bond -= pen;
                    if (info.indexPlus1 != 0) {
                        __totalVerifierBond -= pen;
                        if (info.bond < minStake) _removeFromList(v);
                    }
                    penAmt[i] = pen;
                    slashed += pen;
                }
            }
        }
        uint256 locked = j.lockedStake;
        j.lockedStake = 0;
        uint256 budget = j.budget;
        j.budget = 0;
        j.status = MarketV3Base.Status.Finalized;
        address pt = __jobPaymentToken[jobId];
        uint256 protocolFee = (budget * j.feeBps) / BPS;
        uint256 payout = budget - protocolFee;
        address provider = j.provider;
        address treasury = j.treasury;
        emit ArbiterTimedOut(jobId, 0, false);
        // interactions (after all state changes)
        if (locked > 0) _returnStake(jobId, provider, locked);
        IFeeHook fdHook = IMarketLinks(address(this)).feeDistributor();
        for (uint256 i = 0; i < n; ++i) {
            if (paid[i] == address(0)) {
                emit VerifierAbsent(jobId, c[i]);
                if (penAmt[i] > 0) {
                    _stakingC().slash(c[i], penAmt[i]);
                    emit VerifierPenalized(jobId, c[i], penAmt[i]);
                    if (verifiers[c[i]].indexPlus1 == 0) fdHook.onVerifierInactive(c[i]);
                    else if (memberVote[jobId][c[i]] == 1) fdHook.suspendForMissedDuty(c[i]);
                }
            } else if (amt[i] > 0) { _send(bt, paid[i], amt[i]); emit VerifierFeePaid(jobId, paid[i], amt[i]); }
        }
        if (slashed > 0) {
            ISuperToken(IMarketLinks(address(this)).superToken()).burn(slashed);
            emit Burned(slashed);
        }
        // Same payout as _payProvider: net budget to the provider, whole fee to the distributor.
        _send(pt, provider, payout);
        // Bond remainder compensates the provider. Returning it to the challenger made the stall free.
        if (potLeft > 0) _send(bt, provider, potLeft);
        address fd = address(IMarketLinks(address(this)).feeDistributor());
        IERC20(pt).safeTransfer(fd, protocolFee);
        (uint256 burned, uint256 toStakers) = IFeeSplit(fd).distribute(jobId, pt, protocolFee, treasury);
        emit JobFinalized(jobId, provider, payout, protocolFee, burned, toStakers);
    }

    // ------------------------------------------------------------------ provider stake (SUPER lock vs payment-token escrow)
    /// @dev Market `_payProvider` delegatecalls this so the market stays under EIP-170.
    function returnProviderStake(uint256 jobId) external onlyDelegated {
        MarketV3Base.Job storage j = jobs[jobId];
        uint256 amt = j.lockedStake;
        if (amt == 0) return;
        j.lockedStake = 0;
        _returnStake(jobId, j.provider, amt);
    }

    /// @dev Market `_settle` delegatecalls this. SUPER jobs keep the previous slash / SUPER payout / burn path.
    ///      Other tokens: same bps split in the payment token; the remainder goes to the buyback reserve (never `burn()`).
    function slashAndReimburse(uint256 jobId, uint256 bondLeft, uint256 feesFromBond, uint256 winners, uint8 win, address bt)
        external onlyDelegated returns (uint256 burnedSlash)
    {
        MarketV3Base.Job storage j = jobs[jobId];
        MarketV3Base.Dispute storage d = disputes[jobId];
        uint256 toChallenger;
        uint256 slashAmt = j.lockedStake;
        j.lockedStake = 0;
        address st = IMarketLinks(address(this)).superToken();
        address pt = __jobPaymentToken[jobId];
        if (slashAmt > 0) {
            if (pt == st) {
                _stakingC().slash(j.provider, slashAmt);
                uint256 r = __bondRate[jobId];
                if (r != 0) feesFromBond *= r;
                uint256 reimb = feesFromBond < slashAmt ? feesFromBond : slashAmt;
                uint256 rest = slashAmt - reimb;
                uint256 cShare = (rest * d.slashChallengerBps) / BPS;
                uint256 vShare = winners > 0 ? (rest * d.slashVerifierBps) / BPS : 0;
                burnedSlash = rest - cShare - vShare;
                toChallenger += reimb + cShare;
                if (vShare > 0) burnedSlash += _payWinners(jobId, d.round, win, vShare, winners, st);
                emit ProviderSlashed(jobId, j.provider, slashAmt, burnedSlash);
            } else {
                uint256 fees = feesFromBond;
                if (__bondRate[jobId] == 0) {
                    uint256 rate = j.budget == 0 ? 0 : __jobSuperBudget[jobId] / j.budget;
                    fees = rate == 0 ? 0 : feesFromBond / rate;
                }
                uint256 reimb = fees < slashAmt ? fees : slashAmt;
                uint256 rest = slashAmt - reimb;
                uint256 cShare = (rest * d.slashChallengerBps) / BPS;
                uint256 vShare = winners > 0 ? (rest * d.slashVerifierBps) / BPS : 0;
                uint256 reserved = rest - cShare - vShare;
                if (vShare > 0) reserved += _payWinners(jobId, d.round, win, vShare, winners, pt);
                _send(pt, d.challenger, reimb + cShare);
                if (reserved > 0) {
                    address fd = address(IMarketLinks(address(this)).feeDistributor());
                    IERC20(pt).safeTransfer(fd, reserved);
                    IFeeSplit(fd).addBurnReserve(pt, reserved);
                }
                emit ProviderSlashed(jobId, j.provider, slashAmt, reserved);
            }
        }
        _send(bt, d.challenger, bondLeft);
        if (toChallenger > 0) _send(st, d.challenger, toChallenger);
    }

    function _returnStake(uint256 jobId, address provider, uint256 amt) internal {
        address pt = __jobPaymentToken[jobId];
        if (pt == IMarketLinks(address(this)).superToken()) _stakingC().unlock(provider, amt);
        else _send(pt, provider, amt);
    }

    /// @dev SUPER: slash + burn. Other tokens have no `burn()`: the escrowed stake goes to the buyback reserve.
    function _forfeitProviderStake(uint256 jobId, address provider, uint256 amt) internal {
        address st = IMarketLinks(address(this)).superToken();
        address pt = __jobPaymentToken[jobId];
        if (pt == st) {
            _stakingC().slash(provider, amt);
            emit ProviderSlashed(jobId, provider, amt, amt);
            ISuperToken(st).burn(amt);
            emit Burned(amt);
        } else {
            emit ProviderSlashed(jobId, provider, amt, amt);
            address fd = address(IMarketLinks(address(this)).feeDistributor());
            IERC20(pt).safeTransfer(fd, amt);
            IFeeSplit(fd).addBurnReserve(pt, amt);
        }
    }

    function _payWinners(uint256 jobId, uint256 round, uint8 vote, uint256 pool, uint256 winners, address tok) internal returns (uint256 dust) {
        if (pool == 0) return 0;
        address[] storage committee = _committees[jobId][round];
        uint256 share = pool / winners;
        for (uint256 i = 0; i < committee.length; ++i) {
            address v = committee[i];
            if (memberVote[jobId][v] == vote) _send(tok, v, share);
        }
        return pool - share * winners;
    }

    // ---- helpers: verbatim copies of MarketV3Base (same storage, module immutables)
    function _activeTimestamp() internal view returns (uint256) {
        // In either mode anchor <= block.timestamp, by construction.
        unchecked { return __paused ? _clockAnchor : block.timestamp - _clockAnchor; }
    }

    function _held(address v) internal view returns (uint256) { return verifiers[v].reserved + _drawEngine().frozenHold(v); }

    function _resp(uint256 jobId) internal view returns (uint256) { return _termsC().responseWindow(jobId); }


    function _eligible(uint256 jobId, address challenger, bool excludeRound0, uint256 minStake, uint256 need)
        internal view returns (address[] memory list, uint256[] memory w, uint256 count, uint256 total)
    {
        MarketV3Base.Job storage j = jobs[jobId];
        uint256 n = verifierList.length;
        FrozenVrfDraw e = _drawEngine(); // one self-call for the whole loop
        list = new address[](n);
        w = new uint256[](n);
        for (uint256 i = 0; i < n; ++i) {
            address v = verifierList[i];
            if (v == j.creator || v == j.provider || v == challenger) continue;
            if (excludeRound0 && memberRound[jobId][v] != 0) continue;
            uint256 b = verifiers[v].bond;
            // Candidate must hold, UNRESERVED, this duty's max penalty; checked before the VRF request.
            if (b < minStake || b < verifiers[v].reserved + e.frozenHold(v) + need) continue; // also counts frozen holds; no underflow if a slash left bond < held
            list[count] = v;
            w[count] = b;
            total += b;
            ++count;
        }
    }
}
