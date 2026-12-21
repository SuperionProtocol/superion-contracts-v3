// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import "@openzeppelin/contracts/utils/Pausable.sol";
import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {FrozenVrfDraw} from "../vrf/FrozenVrfDraw.sol";
import {MissionTerms} from "../terms/MissionTerms.sol";

interface IStakingV3 {
    function availableStake(address user) external view returns (uint256);
    function lockedStake(address user) external view returns (uint256);
    function balanceOf(address user) external view returns (uint256);
    function lock(address user, uint256 amount) external;
    function unlock(address user, uint256 amount) external;
    function slash(address user, uint256 amount) external;
    function depositRewards(uint256 amount) external;
}

/// @title MarketV3Base (ABSENT-VERIFIER-2026-11-29)
/// @notice Storage, types, events, errors and shared helpers of SuperionJobMarketplaceV3, moved here VERBATIM and in the
///         SAME ORDER so the market storage layout is unchanged (checked by test). Also inherited by
///         SuperionMarketV3Seats, the code module the market DELEGATECALLs for jury seating (EIP-170 size limit):
///         both contracts therefore read and write exactly the same storage slots. Declares NO new state of its own
///         except the three replacement mappings appended at the end.
abstract contract MarketV3Base is AccessControl, ReentrancyGuard, Pausable {
    using SafeERC20 for IERC20;
    address public treasury;

    // Split appended at the end so V2 numeric values are unchanged.
    enum Status { None, Open, Assigned, Completed, Disputed, Finalized, Refunded, Cancelled, Split }
    enum Phase { None, Draw, Voting, Decided, Done, Arbitration }

    struct Job {
        address creator;
        address provider;
        uint16 feeBps;
        uint16 burnShareBps;
        Status status;
        uint64 deadline;
        uint64 challengeDeadline;
        uint64 disputeDeadline; // reveal deadline of the current round
        uint256 budget;
        /// SUPER jobs: SUPER locked in SuperionStakingV2. Other payment tokens: `providerStakeBps` of `budget`
        /// held in escrow in that token (same unit as `budget`).
        uint256 lockedStake;
        string jobURI;
        string resultURI;
        uint16 treasuryShareBps;
        address treasury;   // frozen at createJob (address(0) => treasury share goes to stakers)
    }

    struct Dispute {
        address challenger;
        address appellant;
        uint8 round;         // 0 = first committee, 1 = appeal
        Phase phase;
        bool outcomeValid;   // round-0 majority result (when Decided)
        uint64 entropyBlock; // Deprecated compatibility metadata; NEVER used for randomness. FEES-2026-11-26: no longer written (always 0; events still carry block.number).
        uint64 appealDeadline;
        bytes32 salt;
        uint256 bond;
        uint256 appealBond;
        uint256 penalty;
        uint256 voteFee;
        uint16 slashVerifierBps;
        uint16 slashChallengerBps;
    }

    struct Round {
        uint8 votesValid;
        uint8 votesInvalid;
        uint64 commitDeadline;
        uint64 revealDeadline;
    }

    struct VerifierInfo {
        uint256 bond;
        uint32 duties;
        uint32 indexPlus1;
        // Sum of the maximum penalties of all open duties (jury seats). Invariant: reserved <= bond.
        uint256 reserved;
        // Selected (result public, not yet seated) jurors hold one more penalty, in drawEngine.frozenHold (see _held).
        // Mere candidates on an open list are only exit-locked (drawEngine.candidacy), with no capacity used.
    }

    uint256 public nextJobId = 1;
    mapping(uint256 => Job) public jobs;
    struct TokenConfig {
        bool allowed;
        uint256 maxBudget;
        uint256 superPerUnit;
    }

    mapping(uint256 => address) public jobPaymentToken;
    mapping(uint256 => uint256) public jobSuperBudget;
    mapping(address => TokenConfig) public paymentTokens;
    mapping(uint256 => Dispute) public disputes;
    mapping(uint256 => mapping(uint256 => Round)) public rounds;
    mapping(uint256 => mapping(uint256 => address[])) internal _committees;
    /// 0 = not a member, 1 = member no commit, 2 = committed, 3 = voted valid, 4 = voted invalid,
    /// 5 = replaced for absence (ABSENT-VERIFIER-2026-11-29; memberRound is kept so it is never drawn again for this job)
    mapping(uint256 => mapping(address => uint8)) public memberVote;
    /// round + 1 the address sits in (0 = none). Round committees are disjoint.
    mapping(uint256 => mapping(address => uint8)) public memberRound;
    mapping(uint256 => mapping(address => bytes32)) public voteCommits;

    mapping(address => VerifierInfo) public verifiers;
    address[] public verifierList;
    uint256 public totalVerifierBond;

    // Challenge/appeal rights AND the current Draw attempt use this clock. Stored struct timestamps
    // remain Unix baselines; effectiveProtectedDeadline is the current UI value.
    // Unpaused: cumulative paused seconds. Paused: frozen active timestamp.
    // pause/unpause flip the representation using timestamp - anchor.
    uint256 internal _clockAnchor;
    mapping(uint256 => uint256) internal _protectedDeadline;
    /// FEES-2026-11-26: 0 = dispute bonds in SUPER (challengeJob). Otherwise (challengeJobInPaymentToken) the bond,
    /// appeal bond and vote fees of this dispute are in the job's payment token and this is the job's frozen
    /// SUPER-per-unit rate (1 on a SUPER job, which is then identical to challengeJob).
    mapping(uint256 => uint256) public bondRate;
    /// ABSENT-VERIFIER-2026-11-29: per-seat response deadline (active clock) = seating time + responseWindow.
    /// A member must commit before it; after it (and before the round's commit deadline) the seat can be replaced.
    mapping(uint256 => mapping(address => uint64)) public seatDeadline;
    /// ABSENT-VERIFIER-2026-11-29: at most ONE replacement draw pending per job. key = FrozenVrfDraw draw key (>= 2,
    /// never reused: 0/1 are the round draws). Pending while fillBy != 0; must be fulfilled AND seated by fillBy.
    struct Replacement { uint64 fillBy; uint8 seat; uint16 key; }
    mapping(uint256 => Replacement) public replacements;
    /// ABSENT-VERIFIER-2026-11-29: replacement draws requested per (job, round); capped at the round's committee size.
    mapping(uint256 => mapping(uint256 => uint8)) public replacementsUsed;

    // ---- FREEZE-2026-12-01 (appended at the END: earlier slots unchanged; mirrored in SuperionMarketV3Seats) ----
    /// Bounded pause (logic in SuperionMarketV3Seats: pause / unpause / unpauseIfExpired, reached via market stubs).
    /// A pause EPISODE starts with a pause made after at least PAUSE_COOLDOWN of continuous unpaused time; pauses made
    /// sooner continue the same episode. An episode ends at most MAX_PAUSE_DURATION after it started (then anyone may
    /// unpause and no new pause is accepted until PAUSE_COOLDOWN after that unpause).
    uint64 public pauseEpisodeStart;
    uint64 public lastUnpause;
    /// Pull fallback: token => account => amount a direct transfer could not deliver (e.g. a USDC address blacklisted
    /// by Circle, or any reverting transfer). Settlement never reverts for that; the account calls withdraw(token).
    mapping(address => mapping(address => uint256)) public pendingWithdrawals;
    /// Arbiter safety exit: ACTIVE-clock time the dispute entered Phase.Arbitration (pauses do not count).
    mapping(uint256 => uint256) public arbitrationSince;
    /// ASSIGN-GRIEF-2026-12-14: unix time the current provider took the job. Written by the seats module.
    /// Appended at the end so every earlier slot stays put (the seats module mirrors this layout).
    mapping(uint256 => uint64) internal assignedAt;

    event TreasuryUpdated(address indexed treasury);
    event JobCreated(uint256 indexed jobId, address indexed creator, uint256 budget, uint16 feeBps, string jobURI);
    event JobPaymentTokenSet(uint256 indexed jobId, address indexed paymentToken);
    event PaymentTokenUpdated(address indexed token, bool allowed, uint256 maxBudget, uint256 superPerUnit);
    event JobAssigned(uint256 indexed jobId, address indexed provider, uint256 lockedStake);
    /// ASSIGN-GRIEF-2026-12-14: creator ended an assignment that never delivered, and the job is Open again.
    event JobReopened(uint256 indexed jobId);
    event JobCompleted(uint256 indexed jobId, string resultURI, uint256 challengeDeadline);
    event JobChallenged(uint256 indexed jobId, address indexed challenger, uint256 bond, bytes32 seedCommit, uint256 entropyBlock);
    // Deprecated ABI event: never emitted by the VRF path.
    event EntropyRetargeted(uint256 indexed jobId, uint256 round, uint256 entropyBlock);
    event CommitteeSelected(uint256 indexed jobId, address[] committee, uint256 voteCommitDeadline, uint256 voteRevealDeadline);
    event ChallengeCancelled(uint256 indexed jobId, uint256 round, uint256 bondReturned);
    event DisputeDecided(uint256 indexed jobId, bool providerValid, uint256 appealDeadline);
    event Appealed(uint256 indexed jobId, address indexed appellant, uint256 appealBond, uint256 entropyBlock);
    event VoteCommitted(uint256 indexed jobId, address indexed verifier, bytes32 commitHash);
    event VoteCast(uint256 indexed jobId, address indexed verifier, bool providerValid);
    event VerifierFeePaid(uint256 indexed jobId, address indexed verifier, uint256 amount);
    event DisputeResolved(uint256 indexed jobId, bool providerValid, bool byArbiter);
    event ArbitrationRequested(uint256 indexed jobId, uint256 round);
    event JobSplit(uint256 indexed jobId, uint256 toProvider, uint256 toCreator);
    event JobFinalized(uint256 indexed jobId, address indexed provider, uint256 payout, uint256 fee, uint256 burned, uint256 toStakers);
    event TreasuryPaid(uint256 indexed jobId, address indexed treasury, uint256 amount);
    event JobRefunded(uint256 indexed jobId, address indexed creator, uint256 amount);
    event JobCancelled(uint256 indexed jobId);
    event ProviderSlashed(uint256 indexed jobId, address indexed provider, uint256 amount, uint256 burned);
    event VerifierPenalized(uint256 indexed jobId, address indexed verifier, uint256 amount);
    /// ABSENT-VERIFIER-2026-11-29: transparency only, no penalty attached.
    event VerifierAbsent(uint256 indexed jobId, address indexed verifier);
    event ReplacementRequested(uint256 indexed jobId, uint256 round, uint256 seat, address indexed absent, uint256 drawKey);
    event VerifierReplaced(uint256 indexed jobId, uint256 round, address indexed absent, address indexed replacement, uint256 responseDeadline);
    event VerifierRegistered(address indexed verifier, uint256 bond);
    event VerifierExited(address indexed verifier, uint256 bondReleased);
    event Burned(uint256 amount);
    /// FREEZE-2026-12-01 (also emitted from the seat module at the market address; declared here for the market ABI)
    event PaymentDeferred(address indexed token, address indexed account, uint256 amount);
    event Withdrawn(address indexed token, address indexed account, uint256 amount);
    event ArbiterTimedOut(uint256 indexed jobId, uint256 round, bool roundZeroOutcomeApplied);
    event PauseExpired(address indexed caller, uint256 episodeStart);

    error InvalidParams();
    error InvalidState();
    error NotAllowed();
    error NoMajority();
    error HasMajority();
    error TooEarly();
    error TooLate();
    error VerifierCapReached();
    error BadCommit();
    error NotEnoughVerifiers();
    error JobTooLarge();
    error StakeReserved();
    error TokenNotAllowed();
    error ReplacementLimit();
    error PauseCooldown();
    error NothingToWithdraw();

    function _engine() internal view virtual returns (FrozenVrfDraw);
    function _terms() internal view virtual returns (MissionTerms);

    function _activeTimestamp() internal view returns (uint256) {
        // In either mode anchor <= block.timestamp, by construction.
        unchecked { return paused() ? _clockAnchor : block.timestamp - _clockAnchor; }
    }

    /// FREEZE-2026-12-01: push first; if the transfer reverts or returns false (USDC blacklist, paused token...),
    /// credit pendingWithdrawals instead so a mission, refund or fee settlement can never be blocked by a recipient.
    function _send(address token, address to, uint256 amount) internal {
        if (amount == 0) return;
        if (!IERC20(token).trySafeTransfer(to, amount)) {
            pendingWithdrawals[token][to] += amount;
            emit PaymentDeferred(token, to, amount);
        }
    }

    function _held(address v) internal view returns (uint256) { return verifiers[v].reserved + _engine().frozenHold(v); }


    function _closeReplacement(uint256 jobId) internal {
        Replacement storage p = replacements[jobId];
        if (p.fillBy != 0) { p.fillBy = 0; _engine().close(jobId, p.key); }
    }


    function _eligible(uint256 jobId, address challenger, bool excludeRound0, uint256 minStake, uint256 need)
        internal view returns (address[] memory list, uint256[] memory w, uint256 count, uint256 total)
    {
        Job storage j = jobs[jobId];
        uint256 n = verifierList.length;
        list = new address[](n);
        w = new uint256[](n);
        for (uint256 i = 0; i < n; ++i) {
            address v = verifierList[i];
            if (v == j.creator || v == j.provider || v == challenger) continue;
            if (excludeRound0 && memberRound[jobId][v] != 0) continue;
            uint256 b = verifiers[v].bond;
            // Candidate must hold, UNRESERVED, this duty's max penalty; checked before the VRF request.
            if (b < minStake || b < _held(v) + need) continue; // also counts frozen holds; no underflow if a slash left bond < held
            list[count] = v;
            w[count] = b;
            total += b;
            ++count;
        }
    }
}
