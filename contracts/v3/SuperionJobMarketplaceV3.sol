// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {MarketV3Base, IStakingV3} from "./MarketV3Base.sol";

interface ISeatModuleId { function SEATS_MODULE_ID() external view returns (bytes32); }
interface ISeatStake {
    function unlockProviderStake(uint256 jobId) external;
    function slashAndReimburse(uint256 jobId, uint256 bondLeft, uint256 feesFromBond, uint256 winners, uint8 win, address bt) external returns (uint256 burnedSlash);
}
import "../v2/ISuperToken.sol";
import {FrozenVrfDraw} from "../vrf/FrozenVrfDraw.sol";
import {MissionTerms} from "../terms/MissionTerms.sol";
import {SuperionFeeDistributor} from "../fees/SuperionFeeDistributor.sol";


/**
 * @title SuperionJobMarketplaceV3
 * @notice Verified-work escrow marketplace (V3). Changes vs V2.1 (see CHANGELOG_V3.md):
 *   1. committee = independent stake-weighted draws without replacement, parties excluded;
 *   2. randomness = single VRF2.5 request, snapshot fixed before request; no blockhash/retarget path;
 *      local prototype uses an explicitly labelled oracle mock, NOT a verified real VRF delivery;
 *   3. timely challenge/appeal filing does not require a full jury; Draw has a pause-aware deadline;
 *      missing jurors never cancel a funded dispute or pay a party automatically;
 *   4. dedicated ARBITER_ROLE: indefinite binary arbitration after failed Draw or Voting, no auto split;
 *      approved policy: arbitral appeal reversal never penalizes the former round-0 majority;
 *   5. equal per-vote fee to every revealing verifier, whatever the verdict; treasury share of fees (hard cap);
 *   6. bond / penalty / vote fee = bps of job value with min/max floors;
 *   7. revealed minority votes are not slashed; one appeal round (bigger committee, bigger bond).
 *      A juror who has not committed within responseWindow can be replaced. A commit with no reveal pays
 *      noRevealPenaltyBps of the duty penalty (0..100 %). A selected juror who never commits pays
 *      noCommitPenaltyBps (0 = off). The appeal jury, not the Safe, slashes an overturned majority.
 *   8. job value capped relative to total registered verifier stake.
 */
contract SuperionJobMarketplaceV3 is MarketV3Base {
    using SafeERC20 for IERC20;
    FrozenVrfDraw public immutable drawEngine;
    /// Rule history; each mission is bound to the version current at its creation.
    MissionTerms public immutable terms;
    /// FEES-2026-11-26: fee split, verifier/staker reward pools and buyback-and-burn reserve. Separate contract
    /// (EIP-170/EIP-3860 size limits), deployed just before this one for this exact address; immutable link.
    SuperionFeeDistributor public immutable feeDistributor;
    /// ABSENT-VERIFIER-2026-11-29: delegatecall-only seating module (SuperionMarketV3Seats), deployed just before this
    /// contract (EIP-170 / EIP-3860 size limits) and fixed here forever (immutable, no setter, no upgrade).
    address public immutable seatModule;

    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");
    bytes32 public constant ARBITER_ROLE = keccak256("ARBITER_ROLE");

    uint256 public constant BPS = 10_000;
    uint256 public constant MAX_FEE_BPS = 1_000;            // fee <= 10 % of budget
    uint256 public constant MAX_TREASURY_SHARE_BPS = 5_000; // treasury <= 50 % of the fee (hard cap)
    uint256 public constant MAX_VERIFIERS = 200;
    uint256 public constant MAX_COMMITTEE = 15;
    uint256 public constant MAX_JOB_DURATION = 365 days;
    uint256 internal constant ARBITER_TIMEOUT = 30 days; // FREEZE-2026-12-01: same value as SuperionMarketV3Seats.ARBITER_TIMEOUT
    // FEES-2026-11-26: duplicate MIN_BOND_FLOOR getter removed (EIP-170); the enforced floor is in MissionTerms (1e15).
    // FEES-2026-11-26: deprecated BLOCKHASH_WINDOW getter (value 256, never used) removed to stay under EIP-170.

    ISuperToken public immutable superToken;
    IStakingV3 public immutable staking;

    address public immutable fallbackTreasury;

    constructor(address _superToken, address _staking, address admin, address pauser, address arbiter, address _treasury, MissionTerms.Params memory p, FrozenVrfDraw.Config memory vrf, SuperionFeeDistributor _feeDistributor, address _seatModule) {
        drawEngine = new FrozenVrfDraw(vrf);
        terms = new MissionTerms(p);
        if (_superToken == address(0) || _staking == address(0) || admin == address(0)) revert InvalidParams();
        if (_feeDistributor.market() != address(this) || address(_feeDistributor.superToken()) != _superToken || address(_feeDistributor.staking()) != _staking) revert InvalidParams();
        feeDistributor = _feeDistributor;
        // ABSENT-VERIFIER-2026-11-29: the module must be a SuperionMarketV3Seats (identity constant), never an EOA.
        if (_seatModule.code.length == 0 || ISeatModuleId(_seatModule).SEATS_MODULE_ID() != keccak256("SUPERION_MARKET_V3_SEATS_V1")) revert InvalidParams();
        seatModule = _seatModule;
        superToken = ISuperToken(_superToken);
        staking = IStakingV3(_staking);
        fallbackTreasury = admin;
        _grantRole(DEFAULT_ADMIN_ROLE, admin);
        if (pauser != address(0)) _grantRole(PAUSER_ROLE, pauser);
        if (arbiter != address(0)) _grantRole(ARBITER_ROLE, arbiter);
        treasury = _treasury;
        emit TreasuryUpdated(_treasury);
    }

    // ------------------------------------------------------------------ governance
    // Rule changes: terms.setParams / terms.setFees, gated by THIS contract's DEFAULT_ADMIN_ROLE.
    function setTreasury(address t) external onlyRole(DEFAULT_ADMIN_ROLE) {
        treasury = t;
        emit TreasuryUpdated(t);
    }

    /// FREEZE-2026-12-01: body moved VERBATIM to seatModule (EIP-170 room); same ABI, DEFAULT_ADMIN_ROLE check, event.
    function setPaymentToken(address, bool, uint256, uint256) external { _delegateSeats(); }


    /// FREEZE-2026-12-01: BOUNDED PAUSE. pause/unpause keep the same ABI, roles, events and clock-anchor flip, but the
    /// code runs in `seatModule` (EIP-170). A pause episode lasts at most MAX_PAUSE_DURATION (14 days, wall clock) after
    /// which ANYONE may call unpauseIfExpired(); quick unpause/re-pause does not reset it; after a full episode no new
    /// pause is accepted before PAUSE_COOLDOWN (2 days) of unpaused time (user grace window). Constants: seatModule().
    function pause() external { _delegateSeats(); }
    function unpause() external { _delegateSeats(); }
    function unpauseIfExpired() external { _delegateSeats(); }
    /// FREEZE-2026-12-01: pull side of _send (amounts a direct transfer could not deliver); to msg.sender only.
    function withdraw(address) external { _delegateSeats(); }


    /// @notice Effective Unix deadline of the latest challenge/appeal/Draw window.
    ///         During a pause it moves with wall time; remaining active time freezes.
    ///         After a new appeal window starts, this getter describes that window.
    function effectiveProtectedDeadline(uint256 jobId) external view returns (uint256) {
        uint256 deadline = _protectedDeadline[jobId];
        return deadline == 0 ? 0 : deadline + (block.timestamp - _activeTimestamp());
    }

    // ------------------------------------------------------------------ views
    function verifierCount() external view returns (uint256) { return verifierList.length; }
    function committeeOf(uint256 jobId) external view returns (address[] memory) { return _committees[jobId][disputes[jobId].round]; }
    function committeeOfRound(uint256 jobId, uint256 round) external view returns (address[] memory) { return _committees[jobId][round]; }

    /// @notice Quote under CURRENT rules (new missions). Filed disputes use the mission's bound version.
    function disputeAmounts(uint256 budget) external view returns (uint256 bond, uint256 penalty, uint256 voteFee) {
        return terms.quote(budget);
    }

    function maxJobBudget() public view returns (uint256) {
        (, uint256 cap) = terms.registryRule();
        return (totalVerifierBond * cap) / BPS;
    }

    function maxJobBudgetForToken(address paymentToken) external view returns (uint256) {
        uint256 cap = maxJobBudget();
        if (paymentToken == address(superToken)) return cap;
        TokenConfig memory cfg = paymentTokens[paymentToken];
        if (!cfg.allowed || cfg.superPerUnit == 0) return 0;
        uint256 byStake = cap / cfg.superPerUnit;
        return byStake < cfg.maxBudget ? byStake : cfg.maxBudget;
    }

    // ------------------------------------------------------------------ verifiers
    function registerVerifier() external { (uint256 minStake,) = terms.registryRule(); _register(minStake); }

    /// @notice Register with a bond above the minimum: committee draws are weighted by bond.
    function registerVerifierWithStake(uint256 amount) external { _register(amount); }

    function _register(uint256 bond) internal nonReentrant {
        VerifierInfo storage v = verifiers[msg.sender];
        if (v.indexPlus1 != 0 || v.bond != 0) revert InvalidState();
        (uint256 minStake,) = terms.registryRule();
        if (bond < minStake) revert InvalidParams();
        if (verifierList.length >= MAX_VERIFIERS) revert VerifierCapReached();
        v.bond = bond;
        verifierList.push(msg.sender);
        v.indexPlus1 = uint32(verifierList.length);
        totalVerifierBond += bond;
        staking.lock(msg.sender, bond); // effects before interaction (CEI)
        emit VerifierRegistered(msg.sender, bond);
    }

    /// Seat reservations + selected-juror holds (Ready VRF draws). Invariant target: _held(v) <= bond.

    /// FREEZE-2026-12-01: body moved VERBATIM to seatModule (EIP-170 room); same ABI, rules, events.
    function exitVerifier() external { _delegateSeats(); }

    function _removeFromList(address who) internal {
        VerifierInfo storage v = verifiers[who];
        uint256 idx = v.indexPlus1 - 1;
        uint256 last = verifierList.length - 1;
        if (idx != last) {
            address moved = verifierList[last];
            verifierList[idx] = moved;
            verifiers[moved].indexPlus1 = uint32(idx + 1);
        }
        verifierList.pop();
        v.indexPlus1 = 0;
        totalVerifierBond -= v.bond;
    }

    // ------------------------------------------------------------------ jobs
    function createJob(uint256 budget, uint256 duration, string calldata jobURI)
        external nonReentrant whenNotPaused returns (uint256 jobId)
    {
        return _createJob(address(superToken), budget, duration, jobURI);
    }

    function createJobWithToken(address paymentToken, uint256 budget, uint256 duration, string calldata jobURI)
        external nonReentrant whenNotPaused returns (uint256 jobId)
    {
        return _createJob(paymentToken, budget, duration, jobURI);
    }

    function _createJob(address paymentToken, uint256 budget, uint256 duration, string calldata jobURI)
        internal returns (uint256 jobId)
    {
        if (paymentToken == address(0) || budget == 0 || duration == 0 || duration > MAX_JOB_DURATION || bytes(jobURI).length == 0) revert InvalidParams();
        jobId = nextJobId++;
        Job storage j = jobs[jobId];
        uint256 cap = maxJobBudget();
        uint256 sb;
        if (paymentToken == address(superToken)) {
            if (budget > cap) revert JobTooLarge();
            sb = budget;
        } else {
            TokenConfig memory cfg = paymentTokens[paymentToken];
            if (!cfg.allowed) revert TokenNotAllowed();
            if (budget > cfg.maxBudget || budget > cap / cfg.superPerUnit) revert JobTooLarge();
            sb = budget * cfg.superPerUnit;
            if (sb == 0) revert JobTooLarge();
        }
        jobSuperBudget[jobId] = sb;
        (j.feeBps, j.burnShareBps, j.treasuryShareBps) = terms.bind(jobId);
        uint256 beforeBal = paymentToken == address(superToken) ? 0 : IERC20(paymentToken).balanceOf(address(this));
        IERC20(paymentToken).safeTransferFrom(msg.sender, address(this), budget);
        if (paymentToken != address(superToken) && IERC20(paymentToken).balanceOf(address(this)) - beforeBal != budget) revert InvalidParams();
        jobPaymentToken[jobId] = paymentToken;
        j.creator = msg.sender;
        j.budget = budget;
        j.treasury = treasury;
        j.deadline = uint64(block.timestamp + duration);
        j.status = Status.Open;
        j.jobURI = jobURI;
        emit JobCreated(jobId, msg.sender, budget, j.feeBps, jobURI);
        if (paymentToken != address(superToken)) emit JobPaymentTokenSet(jobId, paymentToken);
    }

    /// ASSIGN-GRIEF-2026-12-14: body in the seats module (EIP-170). Same ABI. Also refuses a job that is now
    /// above the live verifier-stake cap, and records `assignedAt` for the acceptance window.
    /// SUPER jobs lock the provider stake in SuperionStakingV2. Other payment tokens pull that stake
    /// (`providerStakeBps` of `budget`) into escrow in the job's payment token.
    /// whenNotPaused stays here so the pause error is raised by this contract (same selector the other entry points use).
    function assignJob(uint256) external whenNotPaused { _delegateSeats(); }

    function submitResult(uint256 jobId, string calldata resultURI) external {
        Job storage j = jobs[jobId];
        if (msg.sender != j.provider) revert NotAllowed();
        if (j.status != Status.Assigned || block.timestamp > j.deadline) revert InvalidState();
        if (bytes(resultURI).length == 0) revert InvalidParams();
        j.resultURI = resultURI;
        j.status = Status.Completed;
        (uint256 period,) = terms.windows(jobId);
        j.challengeDeadline = uint64(block.timestamp + period);
        _protectedDeadline[jobId] = _activeTimestamp() + period;
        emit JobCompleted(jobId, resultURI, j.challengeDeadline);
    }

    /// @notice Pays the worker only when the unchallenged, protected challenge period has ended.
    /// Allowed during a pause like finalizeDispute: the protected clock is frozen, so only a window that had
    /// already expired BEFORE the pause can be settled (N2 symmetry fix).
    function finalizeJob(uint256 jobId) external nonReentrant {
        Job storage j = jobs[jobId];
        if (j.status != Status.Completed) revert InvalidState();
        if (_activeTimestamp() <= _protectedDeadline[jobId]) revert TooEarly();
        _payProvider(jobId, j); // also returns the provider stake (SUPER unlock, or payment-token escrow)
    }

    function cancelJob(uint256 jobId) external nonReentrant whenNotPaused {
        Job storage j = jobs[jobId];
        if (msg.sender != j.creator) revert NotAllowed();
        if (j.status != Status.Open) revert InvalidState();
        j.status = Status.Cancelled;
        uint256 amount = j.budget;
        j.budget = 0;
        _send(jobPaymentToken[jobId], j.creator, amount);
        emit JobCancelled(jobId);
    }

    /// ASSIGN-GRIEF-2026-12-14: body in the seats module. After the deadline a missing delivery refunds the
    /// creator and forfeits the provider's locked stake (SUPER burned; other tokens to the buyback reserve).
    function reclaimExpired(uint256) external whenNotPaused { _delegateSeats(); }

    /// @notice Creator ends an assignment that has not been delivered, once ASSIGN_GRACE (1 day, seats module)
    ///         has passed since assignJob. `refund` true: escrow back to the creator. false: job is Open again.
    ///         Either way the provider's locked stake is forfeited (SUPER burned; other tokens to the buyback
    ///         reserve — those tokens have no `burn()`). A submitted result is not touched
    ///         (status is no longer Assigned).
    function releaseUndelivered(uint256, bool) external whenNotPaused { _delegateSeats(); }

    // ------------------------------------------------------------------ challenge & committee draw
    /// @param seedCommit any non-zero salt chosen by the challenger (kept for interface compatibility;
    ///        no reveal is needed any more). One challenge per job.
    function challengeJob(uint256 jobId, bytes32 seedCommit) external nonReentrant whenNotPaused {
        _challenge(jobId, seedCommit, false);
    }

    /// FEES-2026-11-26: same as challengeJob, but the bond (and later the appeal bond and the vote fees of
    /// this dispute) is paid in the job's payment token (e.g. USDC). Verifier deposits and penalties stay SUPER.
    function challengeJobInPaymentToken(uint256 jobId, bytes32 seedCommit) external nonReentrant whenNotPaused {
        _challenge(jobId, seedCommit, true);
    }

    function _challenge(uint256 jobId, bytes32 seedCommit, bool inToken) internal {
        Job storage j = jobs[jobId];
        Dispute storage d = disputes[jobId];
        if (j.status != Status.Completed || d.challenger != address(0)) revert InvalidState();
        if (_activeTimestamp() > _protectedDeadline[jobId]) revert TooLate();
        if (msg.sender == j.provider) revert NotAllowed();
        if (seedCommit == bytes32(0)) revert BadCommit();
        // Filing rights must not depend on the current verifier population.
        // The existing protected Draw window / arbitration route handles shortages.

        (uint256 bond, uint256 penalty, uint256 voteFee, uint16 sv, uint16 sc) = terms.filing(jobId, jobSuperBudget[jobId]);
        address bt = address(superToken);
        if (inToken) {
            bt = jobPaymentToken[jobId]; // on a SUPER job: r == 1, identical to challengeJob
            uint256 r = jobSuperBudget[jobId] / j.budget; // exact: jobSuperBudget = budget * superPerUnit (frozen at creation)
            bondRate[jobId] = r;
            bond = (bond + r - 1) / r; // round UP: the bond never covers less than the SUPER rule
            voteFee = voteFee / r;     // round DOWN: bond >= voteFee * committeeSize still holds
        }
        IERC20(bt).safeTransferFrom(msg.sender, address(this), bond);

        d.challenger = msg.sender;
        d.bond = bond;
        d.penalty = penalty;
        d.voteFee = voteFee;
        d.salt = seedCommit;
        d.slashVerifierBps = sv;
        d.slashChallengerBps = sc;
        d.phase = Phase.Draw;
        j.status = Status.Disputed;
        emit JobChallenged(jobId, msg.sender, bond, seedCommit, block.number);
        _openDraw(jobId, d);
    }

    // The module freezes the population and all selection/voting inputs BEFORE requesting VRF.
    // Draw duration, jury size, vote windows and eligibility minimum come from the mission's bound rules.
    function _openDraw(uint256 jobId, Dispute storage d) internal {
        (uint256 w, uint8 k, uint32 cw, uint32 rw, uint256 minStake) = terms.drawRule(jobId, d.round);
        _protectedDeadline[jobId] = _activeTimestamp() + w;
        (address[] memory list, uint256[] memory weights, uint256 count,) = _eligible(jobId, d.challenger, d.round == 1, minStake, d.penalty);
        // G-2: an appeal whose job is now above the live stake cap is not seated. The draw fails; settlement
        // returns the appeal bond (the appellant did not cause the shortage).
        if (d.round == 1 && jobSuperBudget[jobId] > maxJobBudget()) count = 0;
        drawEngine.open(jobId,d.round,list,weights,count,k,cw,rw,d.penalty); // holds d.penalty on each candidate if the request is sent
    }

    /// @notice Callback liveness check; no permission, side effects or population loop.
    /// ABSENT-VERIFIER-2026-11-29: keys >= 2 are replacement draws, open only while pending and before fillBy.
    function drawRequestOpen(uint256 jobId, uint256 round) external view returns(bool) {
        Dispute storage d = disputes[jobId];
        if (jobs[jobId].status != Status.Disputed) return false;
        if (round > 1) { Replacement storage p = replacements[jobId]; return d.phase == Phase.Voting && p.key == round && _activeTimestamp() <= p.fillBy; }
        return d.phase == Phase.Draw && d.round == round && _activeTimestamp() <= _protectedDeadline[jobId];
    }

    /// ABSENT-VERIFIER-2026-11-29: jury seating code lives in `seatModule` (EIP-170). Same ABI, same storage:
    /// these entry points DELEGATECALL it (no modifier here: the module applies nonReentrant / whenNotPaused itself).
    function drawCommittee(uint256) external { _delegateSeats(); }
    function replaceAbsent(uint256, uint256) external { _delegateSeats(); }
    function seatReplacement(uint256) external { _delegateSeats(); }
    function _delegateSeats() private {
        address m = seatModule;
        assembly ("memory-safe") {
            let ptr := mload(0x40)
            calldatacopy(ptr, 0, calldatasize())
            let ok := delegatecall(gas(), m, ptr, calldatasize(), 0, 0)
            returndatacopy(ptr, 0, returndatasize())
            if iszero(ok) { revert(ptr, returndatasize()) }
            return(ptr, returndatasize())
        }
    }

    /// Internal DELEGATECALL into the seats module (EIP-170). Bubbles the module revert.
    function _delegateSeatsData(bytes memory data) private returns (bytes memory ret) {
        (bool ok, bytes memory r) = seatModule.delegatecall(data);
        if (!ok) {
            assembly ("memory-safe") { revert(add(r, 32), mload(r)) }
        }
        return r;
    }

    function _engine() internal view override returns (FrozenVrfDraw) { return drawEngine; }
    function _terms() internal view override returns (MissionTerms) { return terms; }


    // ------------------------------------------------------------------ votes (commit-reveal)
    /// @param commitHash keccak256(abi.encode(providerValid, salt, msg.sender, jobId))
    function commitVote(uint256 jobId, bytes32 commitHash) external {
        Dispute storage d = disputes[jobId];
        if (jobs[jobId].status != Status.Disputed || d.phase != Phase.Voting) revert InvalidState();
        if (_activeTimestamp() > rounds[jobId][d.round].commitDeadline) revert TooLate();
        if (memberRound[jobId][msg.sender] != d.round + 1 || memberVote[jobId][msg.sender] != 1) revert NotAllowed();
        if (_activeTimestamp() > seatDeadline[jobId][msg.sender]) revert TooLate(); // ABSENT-VERIFIER-2026-11-29: personal response deadline
        if (commitHash == bytes32(0)) revert BadCommit();
        voteCommits[jobId][msg.sender] = commitHash;
        memberVote[jobId][msg.sender] = 2;
        emit VoteCommitted(jobId, msg.sender, commitHash);
    }

    function revealVote(uint256 jobId, bool providerValid, bytes32 salt) external {
        Dispute storage d = disputes[jobId];
        if (jobs[jobId].status != Status.Disputed || d.phase != Phase.Voting) revert InvalidState();
        Round storage rd = rounds[jobId][d.round];
        uint256 t = _activeTimestamp();
        if (t <= rd.commitDeadline) revert TooEarly();
        if (t > rd.revealDeadline) revert TooLate();
        if (memberRound[jobId][msg.sender] != d.round + 1 || memberVote[jobId][msg.sender] != 2) revert NotAllowed();
        if (keccak256(abi.encode(providerValid, salt, msg.sender, jobId)) != voteCommits[jobId][msg.sender]) revert BadCommit();
        if (providerValid) {
            memberVote[jobId][msg.sender] = 3;
            rd.votesValid += 1;
        } else {
            memberVote[jobId][msg.sender] = 4;
            rd.votesInvalid += 1;
        }
        emit VoteCast(jobId, msg.sender, providerValid);
    }

    /// @notice Majority of the current round's committee.
    function majorityOf(uint256 jobId) public view returns (bool decided, bool providerValid) {
        uint256 round = disputes[jobId].round;
        uint256 k = _committees[jobId][round].length;
        if (k == 0) return (false, false);
        uint256 majority = k / 2 + 1;
        Round storage rd = rounds[jobId][round];
        if (rd.votesValid >= majority) return (true, true);
        if (rd.votesInvalid >= majority) return (true, false);
        return (false, false);
    }

    // ------------------------------------------------------------------ resolution & appeal
    /// @notice Round 0 majority -> Decided (appeal window opens). Appeal majority -> final settlement.
    function resolveDispute(uint256 jobId) external nonReentrant whenNotPaused {
        Job storage j = jobs[jobId];
        Dispute storage d = disputes[jobId];
        if (j.status != Status.Disputed || d.phase != Phase.Voting) revert InvalidState();
        Round storage rd = rounds[jobId][d.round];
        bool allRevealed = uint256(rd.votesValid) + rd.votesInvalid == _committees[jobId][d.round].length;
        if (!allRevealed && _activeTimestamp() <= rd.revealDeadline) revert TooEarly();
        (bool decided, bool providerValid) = majorityOf(jobId);
        if (!decided) revert NoMajority();
        if (d.round == 0) {
            d.outcomeValid = providerValid;
            d.phase = Phase.Decided;
            (, uint256 window) = terms.windows(jobId);
            d.appealDeadline = uint64(block.timestamp + window);
            _protectedDeadline[jobId] = _activeTimestamp() + window;
            emit DisputeDecided(jobId, providerValid, d.appealDeadline);
            _closeReplacement(jobId); // ABSENT-VERIFIER-2026-11-29: after the state changes (CEI)
        } else {
            _closeReplacement(jobId); // ABSENT-VERIFIER-2026-11-29
            _settle(jobId, j, d, providerValid);
        }
    }

    /// @notice The losing side of round 0 may appeal once, with a bigger bond, to a bigger, disjoint committee.
    function appeal(uint256 jobId) external nonReentrant whenNotPaused {
        Job storage j = jobs[jobId];
        Dispute storage d = disputes[jobId];
        if (j.status != Status.Disputed || d.phase != Phase.Decided || d.round != 0 || d.appellant != address(0)) revert InvalidState();
        if (_activeTimestamp() > _protectedDeadline[jobId]) revert TooLate();
        bool allowed = d.outcomeValid ? (msg.sender == j.creator || msg.sender == d.challenger) : msg.sender == j.provider;
        if (!allowed) revert NotAllowed();
        // An appeal may be filed even without enough fresh, disjoint jurors.
        // Appeal bond arithmetic unchanged; inputs are the mission's bound rules.
        uint256 ab = terms.appealBond(jobId, d.bond, d.voteFee);
        IERC20(_bondToken(jobId)).safeTransferFrom(msg.sender, address(this), ab);
        d.appellant = msg.sender;
        d.appealBond = ab;
        d.round = 1;
        d.phase = Phase.Draw;
        emit Appealed(jobId, msg.sender, ab, block.number);
        _openDraw(jobId, d);
    }

    /// @notice No appeal before the deadline: settle with the round-0 majority.
    /// Allowed during a pause (finishing an already-open dispute and paying). The protected clock is frozen while
    /// paused, so this only succeeds if the appeal window had already expired before the pause.
    function finalizeDispute(uint256 jobId) external nonReentrant {
        Job storage j = jobs[jobId];
        Dispute storage d = disputes[jobId];
        if (j.status != Status.Disputed || d.phase != Phase.Decided) revert InvalidState();
        if (_activeTimestamp() <= _protectedDeadline[jobId]) revert TooEarly();
        _settle(jobId, j, d, d.outcomeValid);
    }

    /// @notice The authorized arbiter decides after failed Draw or expired no-majority Voting.
    ///         There is no upper time limit, no timeout payout, and no automatic split.
    ///         Production must grant the role to a configured Safe, NOT separately to its owners.
    /// Blocked while paused (emergency freeze): funds stay in escrow until unpause.
    function arbitrate(uint256 jobId, bool providerValid) external nonReentrant whenNotPaused onlyRole(ARBITER_ROLE) {
        Job storage j = jobs[jobId];
        Dispute storage d = disputes[jobId];
        if (j.status != Status.Disputed) revert InvalidState();
        if (d.phase != Phase.Arbitration) _requestArbitration(jobId, d);
        _settle(jobId, j, d, providerValid);
    }

    /// @notice FREEZE-2026-12-01 ARBITER SAFETY EXIT. Permissionless, only ARBITER_TIMEOUT (30 days of ACTIVE time,
    ///         pauses excluded) after the dispute entered Phase.Arbitration without any arbiter decision:
    ///         - appeal round (round 1): a real round-0 jury majority exists -> settle with THAT outcome, exactly as if
    ///           the arbiter had confirmed it (arbitrate(jobId, outcomeValid));
    ///         - round 0 (draw failed or no majority): the delivered work stands (module). Provider is paid as a normal
    ///           finalize (budget minus fee, fee split), stake unlocked, revealing jurors paid from the bond.
    ///           The bond remainder is forfeited to the provider. The creator is not refunded.
    ///         The arbiter can still decide at any time before someone calls this. Blocked while paused (bounded).
    function emergencyRelease(uint256 jobId) external {
        if (disputes[jobId].round == 0) _delegateSeats(); // never returns
        _appealTimeout(jobId);
    }

    function _appealTimeout(uint256 jobId) private nonReentrant whenNotPaused {
        Job storage j = jobs[jobId];
        Dispute storage d = disputes[jobId];
        if (j.status != Status.Disputed || d.phase != Phase.Arbitration) revert InvalidState();
        if (_activeTimestamp() <= arbitrationSince[jobId] + ARBITER_TIMEOUT) revert TooEarly();
        emit ArbiterTimedOut(jobId, 1, true);
        _settle(jobId, j, d, d.outcomeValid);
    }

    /// @notice Permissionless escalation ONLY; this function never pays, refunds, burns or unlocks.
    ///         A live jury majority is never replaced by escalation.
    function resolveStale(uint256 jobId) external nonReentrant {
        Dispute storage d = disputes[jobId];
        if (jobs[jobId].status != Status.Disputed) revert InvalidState();
        _requestArbitration(jobId, d);
    }

    function _requestArbitration(uint256 jobId, Dispute storage d) internal {
        if (d.phase == Phase.Draw) {
            if (_activeTimestamp() <= _protectedDeadline[jobId]) revert TooEarly();
        } else {
            if (d.phase != Phase.Voting) revert InvalidState();
            if (_activeTimestamp() <= rounds[jobId][d.round].revealDeadline) revert TooEarly();
            (bool decided,) = majorityOf(jobId);
            if (decided) revert HasMajority();
        }
        d.phase = Phase.Arbitration;
        arbitrationSince[jobId] = _activeTimestamp(); // FREEZE-2026-12-01: start of the arbiter's response time
        drawEngine.close(jobId,d.round);
        _closeReplacement(jobId); // ABSENT-VERIFIER-2026-11-29
        emit ArbitrationRequested(jobId, d.round);
    }

    // ------------------------------------------------------------------ settlement internals
    /// Pays the equal vote fee to every revealer of `round` out of `pot`.
    /// LIVENESS-2026-12-14: memberVote 2 (committed, never revealed) pays `noReveal` of the duty penalty.
    /// memberVote 1 (selected, never committed) pays `noCommit` and, if still registered, is suspended from
    /// the fee pool. Both amounts are 0 when governance set that bps to 0. A replaced juror is not in the
    /// committee. VerifierAbsent is still emitted. If the slash removes the verifier, _penalize notifies (F-02).
    function _processRound(uint256 jobId, uint256 round, uint256 pot, uint256 fee, uint256 penalty, uint256 noReveal, uint256 noCommit, address bt)
        internal returns (uint256 potLeft, uint256 toBurn)
    {
        address[] storage committee = _committees[jobId][round];
        potLeft = pot;
        for (uint256 i = 0; i < committee.length; ++i) {
            address v = committee[i];
            verifiers[v].duties -= 1;
            verifiers[v].reserved -= penalty; // duty closed: release before any penalty (max one per duty)
            uint8 mv = memberVote[jobId][v];
            if (mv >= 3) {
                uint256 pay = fee < potLeft ? fee : potLeft;
                if (pay > 0) {
                    potLeft -= pay;
                    _send(bt, v, pay);
                    emit VerifierFeePaid(jobId, v, pay);
                }
            } else {
                emit VerifierAbsent(jobId, v);
                if (mv == 2) toBurn += _penalize(jobId, v, noReveal);
                else if (mv == 1) {
                    toBurn += _penalize(jobId, v, noCommit);
                    if (noCommit > 0 && verifiers[v].indexPlus1 != 0) feeDistributor.suspendForMissedDuty(v);
                }
            }
        }
    }

    function _countVotes(uint256 jobId, uint256 round, uint8 vote) internal view returns (uint256 n) {
        address[] storage committee = _committees[jobId][round];
        for (uint256 i = 0; i < committee.length; ++i) if (memberVote[jobId][committee[i]] == vote) ++n;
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

    function _settle(uint256 jobId, Job storage j, Dispute storage d, bool providerValid) internal {
        bool byArbiter = d.phase == Phase.Arbitration;
        d.phase = Phase.Done;
        drawEngine.close(jobId,d.round);
        uint256 dr = d.round; // deciding round
        uint8 win = providerValid ? 3 : 4;
        uint256 toBurn;   // SUPER
        uint256 tokBurn;  // bond token (SUPER or payment token) that would otherwise be burned
        address bt = _bondToken(jobId);

        uint256 nr = (d.penalty * terms.noRevealPenaltyBps(jobId)) / BPS; // NO-REVEAL-PENALTY, cap 100 % since 2026-12-14
        uint256 nc = (d.penalty * terms.noCommitPenaltyBps(jobId)) / BPS;
        (uint256 bondLeft, uint256 nrBurn) = _processRound(jobId, 0, d.bond, d.voteFee, d.penalty, nr, nc, bt);
        toBurn = nrBurn;
        uint256 feesFromBond = d.bond - bondLeft;
        d.bond = 0;

        uint256 appealLeft;
        if (dr == 1) {
            (appealLeft, nrBurn) = _processRound(jobId, 1, d.appealBond, d.voteFee, d.penalty, nr, nc, bt);
            toBurn += nrBurn;
            d.appealBond = 0;
            if (providerValid != d.outcomeValid) {
                // Approved policy: only an actual appeal-jury reversal penalizes the
                // former majority. An arbitral reversal exempts those votes.
                // LIVENESS-2026-12-14: a withheld reveal and a never-committed seat are already charged in
                // _processRound (at most one penalty per duty: an overturned voter revealed, so is not in that set).
                if (!byArbiter) {
                    uint8 wrong = d.outcomeValid ? 3 : 4;
                    address[] storage c0 = _committees[jobId][0];
                    for (uint256 i = 0; i < c0.length; ++i) {
                        if (memberVote[jobId][c0[i]] == wrong) toBurn += _penalize(jobId, c0[i], d.penalty);
                    }
                }
                _send(bt, d.appellant, appealLeft);
                appealLeft = 0;
            }
        }

        uint256 winners = _countVotes(jobId, dr, win);
        // Upheld appeal: remainder rewards the appeal majority. An empty appeal committee means the draw
        // failed (not enough verifiers, or the job is over the live cap). That is not the appellant's
        // fault: the bond comes back. A seated round with no winner still forfeits the remainder.
        if (appealLeft > 0) {
            if (winners > 0) tokBurn += _payWinners(jobId, 1, win, appealLeft, winners, bt);
            else if (_committees[jobId][1].length == 0) _send(bt, d.appellant, appealLeft);
            else tokBurn += appealLeft;
        }

        if (providerValid) {
            // challenger lost: bond remainder = coherence reward for the deciding majority
            if (winners > 0) tokBurn += _payWinners(jobId, dr, win, bondLeft, winners, bt);
            else _send(bt, j.provider, bondLeft);
            emit DisputeResolved(jobId, true, byArbiter);
            _payProvider(jobId, j);
        } else {
            toBurn += _slashAndReimburse(jobId, j, d, bondLeft, feesFromBond, winners, win, bt);
            emit DisputeResolved(jobId, false, byArbiter);
            _refundCreator(jobId, j);
        }
        // FEES-2026-11-26: payment-token amounts cannot be burned as SUPER: they go to the buyback-and-burn reserve.
        if (bt == address(superToken)) toBurn += tokBurn;
        else if (tokBurn > 0) {
            IERC20(bt).safeTransfer(address(feeDistributor), tokBurn);
            feeDistributor.addBurnReserve(bt, tokBurn);
        }
        _burn(toBurn);
    }

    function _slashAndReimburse(uint256 jobId, Job storage, Dispute storage, uint256 bondLeft, uint256 feesFromBond, uint256 winners, uint8 win, address bt)
        internal returns (uint256 burnedSlash)
    {
        burnedSlash = abi.decode(
            _delegateSeatsData(abi.encodeCall(ISeatStake.slashAndReimburse, (jobId, bondLeft, feesFromBond, winners, win, bt))),
            (uint256)
        );
    }

    function _penalize(uint256 jobId, address v, uint256 penalty) internal returns (uint256 p) {
        VerifierInfo storage info = verifiers[v];
        p = penalty;
        if (p > info.bond) p = info.bond;
        if (p == 0) return 0;
        info.bond -= p;
        if (info.indexPlus1 != 0) totalVerifierBond -= p;
        staking.slash(v, p);
        emit VerifierPenalized(jobId, v, p);
        // Registry membership rule stays GLOBAL/current (not a mission term).
        // F-02: removal below the minimum notifies the fee module, same as exitVerifier.
        if (info.indexPlus1 != 0) {
            (uint256 minStake,) = terms.registryRule();
            if (info.bond < minStake) {
                _removeFromList(v);
                feeDistributor.onVerifierInactive(v); // after the registry update
            }
        }
    }

    function _payProvider(uint256 jobId, Job storage j) internal {
        uint256 budget = j.budget;
        j.budget = 0;
        j.status = Status.Finalized;
        _unlockProvider(jobId);

        address pt = jobPaymentToken[jobId];
        address t = j.treasury;
        uint256 fee = (budget * j.feeBps) / BPS;
        // FEES-2026-11-26: the whole fee goes to the module, which splits it with the mission's frozen shares
        // (company / active verifiers / stakers / burn). burned = SUPER burned now; toStakers = stakers' share.
        // The module applies the previous zero-treasury rule (SUPER: to stakers; other token: fallbackTreasury).
        _send(pt, j.provider, budget - fee); // FREEZE-2026-12-01: a blacklisted provider cannot block the fee split
        IERC20(pt).safeTransfer(address(feeDistributor), fee); // a 0 fee is a no-op transfer and a no-op split
        (uint256 burned, uint256 toStakers) = feeDistributor.distribute(jobId, pt, fee, t);
        emit JobFinalized(jobId, j.provider, budget - fee, fee, burned, toStakers);
    }

    /// SUPER jobs unlock SuperionStakingV2. Other payment tokens return the escrowed provider stake.
    function _unlockProvider(uint256 jobId) internal {
        _delegateSeatsData(abi.encodeCall(ISeatStake.unlockProviderStake, (jobId)));
    }

    function _refundCreator(uint256 jobId, Job storage j) internal {
        uint256 amount = j.budget;
        j.budget = 0;
        j.status = Status.Refunded;
        _send(jobPaymentToken[jobId], j.creator, amount);
        emit JobRefunded(jobId, j.creator, amount);
    }

    function _bondToken(uint256 jobId) internal view returns (address) {
        return bondRate[jobId] == 0 ? address(superToken) : jobPaymentToken[jobId];
    }

    function _burn(uint256 amount) internal {
        if (amount > 0) {
            superToken.burn(amount);
            emit Burned(amount);
        }
    }
}
