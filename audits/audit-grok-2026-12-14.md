# Superion V3 independent security audit

**Scope:** `main` at `2746803fa0fa8e42731f2a37c29a984f793946c3` (7 December 2026 deployment sources, plus the documentation commit on top).  
**Reviewer:** independent pass. The branch `audit-2026-12-14`, pull request #5, and any `audits/` file dated 2026-12-14 were not read.  
**Method:** line-by-line review of the V3 market, seat module, frozen VRF consumer, mission terms, fee distributor, staking, governance timelock, Safe guard, SUPER token, and the non-custodial helpers (`CodeMissionSuites`, `CertificateRegistry`). Findings at Medium or above are demonstrated in `test/audit-grok-2026-12-14.test.js`. No production contract was modified. Nothing was deployed and no key was used.

**Already fixed, and not re-opened:** F1 (`updateMarket` while any stSUPER exists), F2 (round-0 silent arbiter no longer refunds the client), F-02 (slash removal notifies the fee module), `07be7a2` (a later `exitVerifier` keeps that suspension), the KupiaSec zero-supply reward capture, and F-03 (an exited verifier cannot claim while unregistered). F-03 is treated as intentional.

## Executive summary

No unprivileged path was found that lets an arbitrary caller take another user's escrow, mint a second operator over existing stakers, bypass the 48-hour timelock, or rewrite a commit after seeing other reveals.

Four Medium issues remain. They are incentive and default-outcome bugs, each demonstrated:

1. Verifier-fee weight is the bond at the moment of `checkIn`. An address that is not in the registry until the final block of the epoch collects the same share as a verifier who was checked in the whole epoch.
2. The job-size cap is applied only when the job is created. Verifiers can exit afterwards. In the PoC, 30% of the stake that justified a 5,000 SUPER job becomes the entire round-0 jury. The appeal cannot be seated. If the Safe does not rule inside 30 days, `emergencyRelease` pays that jury's verdict and burns the appeal bond.
3. A juror who committed with the majority and then withholds the reveal is slashed for 10% of the duty penalty. The jurors who revealed the same vote are slashed for 100% if the appeal overturns them. On the tested job the withhold is 60 SUPER cheaper after the forgone vote fee.
4. Round-0 `emergencyRelease` does not charge that 10% at all. One committed juror can keep a split 3-person jury from reaching a majority. Thirty silent days later the provider is paid and the withholder's bond is unchanged. The same votes cost 10 SUPER if the Safe calls `arbitrate`.

One Low issue: `createJob` rejects a constant fee-on-transfer token, and the challenge and appeal pulls do not repeat that balance check. A whitelisted token that fees only small transfers lets the job open and then makes `finalizeDispute` revert, leaving the escrow in the market.

USDC (6 decimals), Circle blacklist on payout, reentrancy guards, the timelock role filter, the stake-weighted VRF draw, and staking solvency under the queue-recipient fix were checked and held on the paths below.

**Mainnet: not ready.** The Medium items should be fixed or explicitly accepted, and the checklist at the end is still open (VRF subscription, parameter set, token pause, buyback keeper).

## Findings

| ID | Title | Severity | Confidence |
|---|---|---|---|
| G-1 | Last-block `checkIn` takes a full share of the epoch's verifier fees | Medium | High |
| G-2 | Stake cap is stale after exits; a failed appeal timeout adopts that jury | Medium | High |
| G-3 | Withholding a committed reveal dodges the appeal slash | Medium | High |
| G-4 | Round-0 timeout pays the provider and does not charge a withheld reveal | Medium | High |
| G-5 | Bond pull does not measure tokens received; a small-transfer fee locks the dispute | Low | High |

No Critical or High finding.

### G-1 — Last-block `checkIn` takes a full share of the epoch's verifier fees

**Where:** `contracts/fees/SuperionFeeDistributor.sol:202-220`

**Description.** `checkIn` stores the caller's current verifier bond as their weight for the epoch that is open at that moment. `verifierClaimable` pays `pool * weight / totalWeight` for a past epoch. Nothing in that formula depends on how long the verifier was registered, whether they sat a jury, or whether the fees were already sitting in the pool.

A check-in in the last block before `currentEnd` is inside the epoch, so `_advance` does not roll yet. The next block's `poke` (or any fee distribution) freezes that weight. The caller can register in that same final window.

**Impact.** On a 1,000 SUPER job with the 26 November split (10% fee, 2.5% to verifiers) the pool is 25 SUPER. A verifier checked in for the whole 7-day epoch with a 1,000 bond received 2.5 SUPER. An outsider who staked, registered 9,000, and checked in one second before the epoch ended received 22.5 SUPER. They had taken no verification assignment. Honest verifiers are diluted by anyone who can post bond for one block at the boundary. After the epoch rolls, the new verifier can exit. Unstaking the underlying SUPER still waits the 7-day unbonding period, so the capital cost is real, and on the tested size it is much smaller than a 90% share of the pool.

The same shape applies to a `rollover` that moves leftovers into the current epoch: whoever is checked in at the next boundary shares those leftovers.

**PoC.** `test/audit-grok-2026-12-14.test.js`, case `M-1`. Passing run: honest claim `2.5` SUPER, whale claim `22.5` SUPER, pool `25` SUPER.

**Fix.** Make a check-in apply only to the next epoch (weight is sampled at the epoch boundary for the epoch that just ended, and a registration in the final block misses it). Alternatively, scale weight by the fraction of the epoch the verifier was continuously checked in. Keep the registration check at claim time (F-03).

### G-2 — Stake cap is stale after exits; a failed appeal timeout adopts that jury

**Where:**

- Cap read: `contracts/v3/SuperionJobMarketplaceV3.sol:193-196` (`maxJobBudget` uses `totalVerifierBond` only inside `_createJob`)
- Exit while no seat is held: `contracts/v3/SuperionMarketV3Seats.sol:239-252`
- Appeal timeout adopts round 0: `contracts/v3/SuperionJobMarketplaceV3.sol:482-493`
- Empty appeal round burns the appeal bond: `contracts/v3/SuperionJobMarketplaceV3.sol:584-609` (`winners` on the empty round is 0, so `appealLeft` is added to the burn)

**Description.** `createJob` rejects a budget above `totalVerifierBond * maxJobStakeBps / 10_000`. With the test parameters that ratio is 50%. Nothing freezes the verifier set, and `exitVerifier` succeeds for any verifier who is not in an open draw and holds no seat reservation. A job that was legal at creation can therefore be larger than the cap computed from the stake that is still there when someone files a challenge.

If the remaining verifiers are exactly the round-0 committee and they vote the work valid, the client can still appeal. The appeal draw excludes everyone who already sat. With three verifiers left and an appeal size of five, the frozen draw is `Failed` immediately (`count < size`). `resolveStale` moves the dispute to the Safe. If nobody calls `arbitrate` for 30 days of active time, `emergencyRelease` settles with the stored round-0 outcome.

Because the appeal round has no jurors, that settlement treats the appeal as upheld: the appeal bond is burned, the round-0 bond remainder is paid to the provider (there is no deciding-round winner), and the provider is paid the job minus the fee. The three jurors are not slashed.

The Safe can call `arbitrate(jobId, false)` at any time during those 30 days and refund the client. After `emergencyRelease` the dispute is finished. The provider is the party paid to send that transaction.

**Impact.** PoC, test parameters, ten verifiers bonded at 1,000 SUPER (cap 5,000):

| Step | Result |
|---|---|
| Create a 5,000 SUPER job, then seven verifiers exit | Remaining bond 3,000. New cap 1,500. A fresh 5,000 SUPER job reverts `JobTooLarge`. The existing job stays open. |
| The three remaining verifiers are the whole jury and vote valid | Round-0 outcome is valid. Bonds stay 1,000. |
| Challenger appeals (1,000 SUPER) | Appeal draw `Failed`, 0 candidates. |
| 30 days, `emergencyRelease` | Job `Finalized`. Provider receives 4,800 SUPER (4,750 payout + 50 bond remainder). Creator receives nothing. Appeal bond is not returned. Market SUPER balance is 0. |

The creation-time rule "job ≤ 50% of verifier stake" is false at dispute time: 5,000 against 3,000 bonded. A minority of the stake that sized the job decided it, and the appeal the client is told to file cannot be heard. Silence by the Safe makes that verdict final and confiscates the appeal bond.

On the mainnet proposal the same control flow applies (cap 50%, committee 5, appeal 9, timeout 30 days). Capturing both rounds takes `committeeSize + appealCommitteeSize` distinct seats after everyone else has left. Capturing only round 0 is enough for this timeout path.

**PoC.** `test/audit-grok-2026-12-14.test.js`, case `M-2`.

**Fix.** At `challengeJob`, re-read the cap and reject the dispute, or scale the path, when `jobSuperBudget` is above the live cap. Separately, when the appeal draw fails because fewer than `appealCommitteeSize` eligible verifiers exist, do not burn the appeal bond and do not adopt the round-0 verdict on timeout. Return the appeal bond and leave the case with the Safe until they rule, or apply a documented default that was chosen for "appeal could not be seated."

### G-3 — Withholding a committed reveal dodges the appeal slash

**Where:** `contracts/v3/SuperionJobMarketplaceV3.sol:534-547` and `:588-598`

**Description.** A revealed vote is `memberVote` 3 or 4. A commit that is never revealed stays at 2. `_processRound` pays the vote fee only for 3 or 4, and slashes a 2 for `penalty * noRevealPenaltyBps / 10_000` (1,000 bps, so 10%, in the shipped parameters; the maximum allowed is 25%). The full duty penalty is applied only to revealed round-0 votes that match the outcome the appeal overturned. A commit is not in that set, so the contract never asks what the withheld vote was.

The commit is still binding if they reveal (`keccak256(abi.encode(providerValid, salt, msg.sender, jobId))`). They simply skip `revealVote` after seeing the other reveals. Replacement cannot remove them once they have committed (`memberVote != 1`).

**Impact.** Job of 1,000 SUPER, committee of three, penalty 100 SUPER, vote fee 30 SUPER, no-reveal penalty 10 SUPER. Two jurors reveal "valid". The third committed "valid" and does not reveal. Round 0 still reaches a majority of two. The appeal committee votes "invalid" and overturns.

| Juror | Stake slash | SUPER received | Net |
|---|---|---|---|
| Each revealer of the overturned majority | 100 | 30 vote fee | −70 |
| Withholder (same committed vote) | 10 | 0 | −10 |

The withholder is 60 SUPER better off on this job. They do not change the verdict. The slash that is supposed to make an overturned majority expensive is optional for every juror who is not needed for the majority.

On the mainnet proposal (`penaltyBps` 5,000 capped at 10,000 SUPER, `voteFeeBps` 300, no-reveal 10%), a non-pivotal juror who expects an overturn prefers to withhold for jobs up to the point where the vote fee nearly equals the capped penalty. Example at a 10,000 SUPER job: penalty 5,000, vote fee 300, no-reveal slash 500. Revealing and then being overturned costs 4,700 SUPER. Withholding costs 500.

A pure no-show (never committed) is still unpenalized, and on the historical test parameters `responseWindow` (2 hours) is longer than `voteCommitWindow` (150 seconds), so replacement cannot fire. The mainnet proposal's 3-day commit window and 2-hour response window do allow replacement of a pure no-show. A commit just before the commit deadline closes that door.

**PoC.** `test/audit-grok-2026-12-14.test.js`, case `M-3`. Bonds end at 900, 900, and 990. Staking balances end at 9,900 and 9,990 from a 10,000 stake. Wallet deltas are +30, +30, and 0.

**Fix.** Charge the full reserved duty penalty for `memberVote == 2` on every settlement path, including an overturn. Withholding then costs as much as being on the overturned side, so it stops being a way out of the appeal slash. If a smaller penalty is still wanted for a commit that reveals late, apply it only when the reveal is actually made.

### G-4 — Round-0 timeout pays the provider and does not charge a withheld reveal

**Where:** `contracts/v3/SuperionMarketV3Seats.sol:341-387` (round-0 `emergencyRelease` releases `reserved` and pays only `memberVote >= 3`). The 10% penalty lives only in `_processRound`, which this function does not call. Routing: `contracts/v3/SuperionJobMarketplaceV3.sol:482-485`.

**Description.** F2 correctly stopped a stalled round-0 dispute from refunding the client. The timeout now pays the provider, unlocks their stake, and does not slash jurors. That includes a juror who committed and did not reveal.

`arbitrate` goes through `_settle`, which does charge the 10% penalty. The two exits disagree.

On a committee of three the majority is two. Votes of valid, invalid, and "committed but silent" produce `NoMajority`. `resolveStale` opens arbitration. The provider can wait 30 days and call `emergencyRelease`.

This does not let one juror override two honest jurors who vote the same way. Two "invalid" reveals still finalize against the provider. The hang requires the other votes to stay short of a majority: a split, absent honest jurors, or enough colluding seats to be pivotal. On the mainnet proposal the committee has five seats and the majority is three, so one silent seat does not hang a jury in which three honest jurors voted together.

**Impact.** Same 1,000 SUPER job as G-3.

| Exit | Provider receives | Creator refund | Withholder bond |
|---|---|---|---|
| `emergencyRelease` after 30 days | 990 SUPER (950 payout + 40 bond remainder) | none | 1,000 (unchanged) |
| Safe `arbitrate(true)` on the same votes | provider paid | none | 990 (10 SUPER penalty) |

The withholder's SUPER balance does not increase on the timeout path. Forcing the provider-default costs them the vote fee they chose not to collect, and none of their bond. Relative to the job, that is a cheap way to take the decision away from the jury and hand it to a 30-day silence.

**PoC.** `test/audit-grok-2026-12-14.test.js`, case `M-3b`.

**Fix.** Run the same no-reveal penalty inside round-0 `emergencyRelease` that `_processRound` runs (and, if G-3 is accepted, make that penalty the full duty penalty). Keep F2's rule that a missing jury does not refund the client. The penalty and the default payee are separate.

### G-5 — Bond pull does not measure tokens received; a small-transfer fee locks the dispute

**Severity: Low.** Confidence: High. Included because fee-on-transfer was in the review scope. It needs a whitelisted token that does not fee the job budget and does fee the bond. SUPER and Circle USDC do not do this. A constant 1% fee token is already rejected.

**Where:**

- Job pull, with a balance check: `contracts/v3/SuperionJobMarketplaceV3.sol:207-209`
- Bond pull, amount stored as `d.bond` with no balance check: `contracts/v3/SuperionJobMarketplaceV3.sol:307` (`appeal` at `:442` is the same)
- Failed `transfer` becomes a withdrawal credit: `contracts/v3/MarketV3Base.sol:209-214`
- Fee leg uses `safeTransfer`, which reverts: `contracts/v3/SuperionJobMarketplaceV3.sol:689`

**Description.** For every token other than SUPER, `createJob` requires the market's balance to rise by exactly `budget`. A constant fee-on-transfer token fails that check, so it never becomes a live job. `challengeJobInPaymentToken` and `appeal` transfer the computed bond and record the full amount.

`_send` treats every failed `transfer` as a blacklist-style credit to `pendingWithdrawals`. That is right when the tokens stayed in the market. It is wrong when the transfer reverted because the balance was short: the credit is then larger than the tokens. Under the testnet and mainnet fee (5% or 10%), the later `safeTransfer` of the protocol fee reverts on the shortfall, so the phantom credit is rolled back with the transaction. The dispute simply cannot settle.

**Impact.** PoC token: transfers above 200 USDC (6 decimals) are exact; transfers at or below 200 USDC into the market deliver half. Governance can whitelist it. `createJobWithToken` of 1,000 units succeeds and the market holds 1,000. The challenge bond is recorded as 100 and the market receives 50. After a unanimous "valid" round 0, `finalizeDispute` reverts. Status stays `Disputed`. The market still holds 1,050 units. Cancel and reclaim do not apply. Repeating `finalizeDispute` reverts again.

**PoC.** `test/audit-grok-2026-12-14.test.js`, case `L-1`, token `contracts/test/AuditConditionalFeeToken.sol`.

**Fix.** On the bond and appeal pulls, require the balance to rise by the amount recorded, the same way `_createJob` does, and revert otherwise. In `_send`, credit `pendingWithdrawals` only when the balance actually fell by less than `amount` or the recipient is the one that rejected the tokens. A short balance should revert.

## Checked, and not vulnerable

These were traced and, where a test already exists or a new PoC would have been a negative, left as closed.

**Escrow and state machine.** `Open → Assigned → Completed → Finalized`, with `Cancelled` only from `Open` and `Refunded` from reclaim or a lost provider dispute. The creator cannot assign their own job. A second challenge reverts. Challenge at the protected deadline is allowed and `finalizeJob` at that same timestamp reverts, so the two calls do not both succeed. Round-0 `resolveDispute` records the verdict and opens the appeal; it does not pay. `arbitrate` cannot replace a live majority (`HasMajority`) and cannot run during `Decided`. Status and phase are updated before token transfers on the settlement paths that were executed in the PoCs (market SUPER balance ended at 0 in G-2).

**Reentrancy.** State-changing market entry points that move tokens are `nonReentrant`. `commitVote` and `revealVote` do not call out. The seat module's `nonReentrant` uses the market's ERC-7201 guard via `delegatecall`. The VRF callback's calls into the market are `staticcall`s (`verifiers`) or the view `drawRequestOpen`. A malicious ERC-20 could still be whitelisted; that is G-5 and the whitelist trust note below, and the guard stops it from re-entering the market.

**Access control and the timelock.** `SuperionGovernanceTimelock` sets the delay floor at 48 hours, refuses a lower `updateDelay`, and on `grantRole` allows `DEFAULT_ADMIN_ROLE` only to itself, `OPERATOR_ROLE` only to `officialMarket`, and every other role only to the recorded Safe. `revokeRole` and `renounceRole` cannot drop `OPERATOR_ROLE` from the current market or `DEFAULT_ADMIN_ROLE` from the timelock. `updateMarket` reverts while `staking.totalSupply() > 0` and then revokes the old operator. Direct calls on the seat module revert (`onlyDelegated`). The module address is immutable. The constructor checks `SEATS_MODULE_ID`; deployment still needs a bytecode match, because any contract can return that constant.

**Safe guard (local test copy).** `operation != 0` reverts, so the Safe cannot `delegatecall`. `setGuard`, `enableModule`, `setFallbackHandler`, and a threshold under 2 revert. `checkAfterExecution` checks threshold, owner count, the guard slot, and an empty module list. Safe 1.4.1 does not run guards on module transactions; the guard blocks enabling a module. The guard is what the timelock requires before it will accept a Safe. It is not a substitute for a production review of that bytecode before mainnet.

**VRF.** One request per `(jobId, key)`. The candidate list, weights, size, and windows are stored before the coordinator call. A failed, underfunded, or malformed request becomes `Failed` and is not retried (this is deliberate, so a challenger cannot re-roll). Fulfillment is `onlyCoordinator`. The weighted sample and the capacity check run in the callback, and the selected holds are written in that same transaction. Parties are excluded. Appeal draws exclude anyone with `memberRound != 0`, including a replaced juror. Duplicate request ids fail the new draw. A late callback that finds the window closed does not overwrite a consumed result. Locks from a closed or failed draw are cleared by `close` (called from arbitration and from the next replacement) and non-selected candidates can call `releaseCandidate` once the result is public. Committee indexes fit in the 8-bit packing (`count ≤ 200`).

**Commit/reveal, aside from G-3 and G-4.** The hash binds the vote, the salt, the juror, and the job. Another address cannot reveal it. Reveals start only after the commit deadline, and `replaceAbsent` reverts after that deadline, so a replacement does not sit down during the reveal phase. Extending the commit deadline preserves the reveal-window length. Replacement keys start at 2 and do not collide with round keys 0 and 1. A committed juror cannot be replaced. Seat deadline and commit deadline do not overlap in a way that both accepts a commit and a replacement in the same second.

**Collateral.** Eligibility requires `bond >= reserved + frozenHold + penalty` before the VRF request. The callback skips a candidate who can no longer carry the penalty. One seat reserves exactly that dispute's penalty. A slash in `_penalize` is capped at the verifier bond and is taken from staking locked balance that also covers provider locks, so a verifier slash of the bond amount leaves a separate provider lock in place. F-02 notifies the fee module when removal happens. A later `exitVerifier` of a leftover bond does not notify again.

**Fees and staking solvency.** The fee split is `treasury + verifiers + burn + remainder`, and the remainder is the staker share, so the parts add up to the fee. SUPER staker rewards go through `depositRewards`. With `queueRecipient` set, a deposit at zero supply is forwarded there. The 1-wei capture reproduced on the pre-fix staking contracts does not succeed on `SuperionStakingV2`. Ceiling dust is requeued. `maxPenalty <= minVerifierStake` and `MAX_SUPER_PER_UNIT` keep the USDC-to-SUPER reimbursement multiply inside the supply that the job cap already bounded for SUPER. Verifier and staker claims use floor division; the sum of floors does not exceed the pool. Staker weight is `min(votes at epoch start, votes at epoch end)` over supply at the start, so a mid-epoch depositor has a zero start snapshot. Exiting zeros the current epoch's verifier weight. Past-epoch weight remains and is claimable again if the verifier re-registers (F-03 is the claim-time registration check; that matches the code comments and the 3 December tests).

**USDC and blacklist.** 6-decimal budgets convert with an integer `superPerUnit` (1e12 for 1 USDC = 1 SUPER). The job cap divides before multiplying. A blacklisted payout recipient makes `trySafeTransfer` return false; the tokens stay in the market and `pendingWithdrawals` records them. `withdraw` pays only `msg.sender` and rolls the credit back if the transfer still fails. The protocol fee moves with `safeTransfer` to the distributor, so a blacklisted provider does not block the fee split.

**Pause.** A pause episode is at most 14 days, then anyone can `unpauseIfExpired`. A new episode needs 2 days unpaused. Challenge, appeal, vote, and draw deadlines use the active clock and freeze while paused. `finalizeJob` and `finalizeDispute` stay callable and succeed only when the active clock has already passed the deadline.

**Other contracts.** `CodeMissionSuites` stores hashes and does not hold tokens; hidden checks count only after a matching reveal, and registration is only while the job is `Open`. `CertificateRegistry` does not custody funds; the last admin cannot be removed. `SuperionToken` has no public mint after the constructor supply. Staking tokens are non-transferable.

**Known behaviour left as accepted.** Passive stakers still accrue rewards that arrived during the eligibility delay if they do not touch the contract; an interaction during the delay forfeits that growth into `queuedRewards`. `test/policy-review.test.js` already records this. It blocks same-transaction flash loans. It does not block a staker who arrives before the deposit and waits out the delay. The delay is immutable and must be chosen at deployment (allowed range 30 seconds to 7 days). Delivery deadlines use wall-clock time and keep running during a pause; `submitResult` itself is allowed during the pause until that wall-clock deadline. Bribery of a stake-weighted jury is bounded by the cap and the slash only while both are actually applied; G-2 and G-3 are the holes in that bound. A majority of the stake that is still registered can still take the seats. That is the model's assumption once the cap is live.

## Mainnet readiness

**Not ready.**

| Item | Status |
|---|---|
| G-1 through G-4 fixed or explicitly accepted with the parameter consequences written down | Open |
| G-5: bond and appeal pulls check the received amount before any non-SUPER job is enabled | Open |
| Deploy the mainnet parameter set on purpose. `MARKETPLACE_V3_PARAMS_MAINNET_PROPOSAL` inherits `responseWindow` 2 hours and `voteFeeBps` 300. Commit window in that struct is 3 days, so replacement can run. The historical test struct (`voteCommitWindow` 150, `responseWindow` 7200) cannot replace anyone. | Open |
| VRF: official coordinator, subscription id, key hash, confirmations ≥ 3, `callbackGasLimit` at the measured worst case (the in-repo note is ~1.86M inside a 2.5M limit), `nativePayment` matching how the subscription is funded. `FrozenVrfDraw.open` caps the `requestRandomWords` call at 500,000 gas. A failed request is permanent for that draw. | Open |
| Subscription owner is the Safe, the consumer is this deployment's `FrozenVrfDraw`, and the balance is monitored. A drained subscription sends every new dispute to the Safe. | Open |
| Admin, treasury, proposer, executor, canceller, pauser, and arbiter are the timelock and the 2-of-3 Safe as designed. Deployer holds no role. `queueRecipient` is set and is not `address(0)`. | Open |
| `SuperionToken` pause has no 14-day cap. A paused SUPER token makes `safeTransfer` of the fee revert, so settlement and `emergencyRelease` revert until unpause. Pauser should be the timelock, or pause should be removed before real funds. | Open |
| Buyback `keeper` and `router` can sell the reserve down to `minSuperPerUnit`. Leave the router unset until that adapter is reviewed, and keep the floor current. | Open |
| Whitelist only SUPER and Circle USDC. Confirm `superPerUnit` (1e12 if 1 USDC = 1 SUPER) and `maxBudget`. | Open |
| Seat-module and market bytecode match this commit. The `SEATS_MODULE_ID` check does not prove the bytecode. | Open |
| Safe guard: the copy in this repo is marked local-test. Install on a mainnet Safe only after that bytecode is the one you intend, with threshold ≥ 2. | Open |
| Users can exit during a public `updateMarket` delay. The call reverts if anyone is still staked at execution, including unlocked stake. Unbonding is not slashable by a new operator. | Documented, keep |
| Full `npx hardhat test` on this branch | 469 passing, 0 failing (2m) |

## Test evidence

PoCs: `npx hardhat test test/audit-grok-2026-12-14.test.js` — 5 passing (G-1, G-2, G-3, G-4, G-5).

Full suite: `npx hardhat test` — **469 passing, 0 failing** (2m). That is the previous 464 tests plus these 5 PoCs.
