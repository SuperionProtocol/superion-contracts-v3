// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {MarketV3Base, IStakingV3} from "./MarketV3Base.sol";
import {FrozenVrfDraw} from "../vrf/FrozenVrfDraw.sol";
import {MissionTerms} from "../terms/MissionTerms.sol";

interface IMarketLinks {
    function drawEngine() external view returns (FrozenVrfDraw);
    function terms() external view returns (MissionTerms);
    function staking() external view returns (IStakingV3);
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
    // ---- storage mirror (DO NOT REORDER; must equal SuperionJobMarketplaceV3 storage layout)
    mapping(bytes32 => uint256) private __roles;       // AccessControl._roles (slot 0)
    bool internal __paused;                            // Pausable._paused (slot 1, offset 0)
    address private __treasury;                        // treasury (slot 1, offset 1)
    uint256 private __nextJobId;
    mapping(uint256 => MarketV3Base.Job) internal jobs;
    mapping(uint256 => address) private __jobPaymentToken;
    mapping(uint256 => uint256) private __jobSuperBudget;
    mapping(address => MarketV3Base.TokenConfig) private __paymentTokens;
    mapping(uint256 => MarketV3Base.Dispute) internal disputes;
    mapping(uint256 => mapping(uint256 => MarketV3Base.Round)) internal rounds;
    mapping(uint256 => mapping(uint256 => address[])) internal _committees;
    mapping(uint256 => mapping(address => uint8)) internal memberVote;
    mapping(uint256 => mapping(address => uint8)) internal memberRound;
    mapping(uint256 => mapping(address => bytes32)) private __voteCommits;
    mapping(address => MarketV3Base.VerifierInfo) internal verifiers;
    address[] internal verifierList;
    uint256 private __totalVerifierBond;
    uint256 internal _clockAnchor;
    mapping(uint256 => uint256) internal _protectedDeadline;
    mapping(uint256 => uint256) private __bondRate;
    mapping(uint256 => mapping(address => uint64)) internal seatDeadline;
    mapping(uint256 => MarketV3Base.Replacement) internal replacements;
    mapping(uint256 => mapping(uint256 => uint8)) internal replacementsUsed;

    address private immutable _self;
    /// Identity constant checked by the market constructor.
    bytes32 public constant SEATS_MODULE_ID = keccak256("SUPERION_MARKET_V3_SEATS_V1");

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
    error ReplacementLimit();
    error EnforcedPause(); // same selector as OpenZeppelin Pausable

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
