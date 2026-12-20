# Changelog

All dates are 2026. Everything below is **Base Sepolia testnet only and not audited**. V3 is not deployed on Base mainnet.

## v3 — USDC provider stake in the job payment token (LOCAL ONLY, not deployed)

Nothing deployed. The 20 December Base Sepolia stack is unchanged. **Not audited.**

- **Provider stake follows the job's payment token.** On a SUPER job, `assignJob` still locks `providerStakeBps` of `jobSuperBudget` in `SuperionStakingV2`. On a non-SUPER job (e.g. USDC, 6 decimals), `assignJob` pulls `providerStakeBps` of `j.budget` of that token into market escrow after an ERC-20 `approve`. The provider does not need SUPER, and a SUPER price move does not change the USDC collateral.
- **Return.** Approval, a provider win, and round-0 `emergencyRelease` send the escrowed payment-token stake back to the provider (`_send`, so a blacklisted provider is credited). SUPER jobs still `unlock`.
- **Forfeit without delivery.** `reclaimExpired` and `releaseUndelivered` still refund or reopen and forfeit the stake. SUPER is slashed and burned. USDC and other ERC-20s have no `burn()`: the stake is transferred to `SuperionFeeDistributor` and credited with `addBurnReserve`, the same path already used for payment-token amounts that would otherwise be burned.
- **Disputes.** An invalid verdict applies the existing slash split (fee reimbursement, challenger share, deciding-majority share, remainder) in the payment token. SUPER-bond vote fees convert down by the job's frozen `superPerUnit`. The remainder goes to the buyback reserve. Verifier duty penalties stay SUPER.
- Unlock and invalid-work slash bodies live in `SuperionMarketV3Seats` so the market stays under EIP-170. Storage layout is unchanged (no new slots). Direct calls to the new seats helpers revert.
- Tests: `test/usdc-provider-stake.test.js` plus updates to the USDC / fee / freeze suites. Full suite **515 passing, 0 failing**. Bytecode (EIP-170 24,576): market 23,862 B (margin 714), seats 18,032 B (margin 6,544). Other production runtimes unchanged.

## v3 — 20 December — `onVerifierInactive` epoch-boundary fix (Base Sepolia testnet)

Deployed on **Base Sepolia only** (chain id 84532) on 20 December 2026 from commit [`beed6258`](https://github.com/SuperionProtocol/superion-contracts-v3/commit/beed625803f39ef6d05b47dc21485c73ee942286) on `main` (merge of PR #9). **Not audited. No external audit has been done. Nothing on Base mainnet.** The 14 December 2026 Base Sepolia deployment stays on-chain and is no longer the active stack.

All seven contracts are verified on Basescan ([`deployments/verify-args-onverifierinactive-beed6258-2026-12-20/result.json`](deployments/verify-args-onverifierinactive-beed6258-2026-12-20/result.json)). The read-only on-chain check at block 74,337,649 returned `allChecksOk` true ([`deployments/v3-onverifierinactive-beed6258-2026-12-20.onchain-check.json`](deployments/v3-onverifierinactive-beed6258-2026-12-20.onchain-check.json)). Deployment record: [`deployments/v3-onverifierinactive-beed6258-2026-12-20.baseSepolia.json`](deployments/v3-onverifierinactive-beed6258-2026-12-20.baseSepolia.json).

| Contract | Address | Block |
|---|---|---|
| SuperionJobMarketplaceV3 | [`0x1A8900b35685918B14B16D381EB68FbA69fE089D`](https://sepolia.basescan.org/address/0x1A8900b35685918B14B16D381EB68FbA69fE089D#code) | 74337273 |
| MissionTerms (created by the market) | [`0x72e30469111EF2A29F3c57758a763B1cF460E762`](https://sepolia.basescan.org/address/0x72e30469111EF2A29F3c57758a763B1cF460E762#code) | 74337273 |
| FrozenVrfDraw (created by the market) | [`0x52fF19c5f85b3d184B1DCE3eF8Ce1b6E60c06456`](https://sepolia.basescan.org/address/0x52fF19c5f85b3d184B1DCE3eF8Ce1b6E60c06456#code) | 74337273 |
| SuperionGovernanceTimelock (48 h) | [`0x9e81532cC94A495BCC0EA697E26A422Fd9d89eF5`](https://sepolia.basescan.org/address/0x9e81532cC94A495BCC0EA697E26A422Fd9d89eF5#code) | 74337267 |
| SuperionStakingV2 (V3 stack instance) | [`0x38596314681b052c8ef386587b4633CF809ad680`](https://sepolia.basescan.org/address/0x38596314681b052c8ef386587b4633CF809ad680#code) | 74337257 |
| SuperionMarketV3Seats (delegatecall module) | [`0x6FF4283056367921eEE37F1E823AeB6a43008500`](https://sepolia.basescan.org/address/0x6FF4283056367921eEE37F1E823AeB6a43008500#code) | 74337263 |
| SuperionFeeDistributor (PR #9 fix) | [`0x8536D22a63b59E61adB29fBc293dDd1B791F4Cc3`](https://sepolia.basescan.org/address/0x8536D22a63b59E61adB29fBc293dDd1B791F4Cc3#code) | 74337265 |

The on-chain fee distributor is 10,721 bytes, against 10,495 bytes for the 14 December fee distributor, so the PR #9 code is deployed. All seven runtime bytecodes match the `beed6258` artifacts outside the immutable slots, with identical metadata. The deployment used 15 transactions and 0.000121611 ETH in fees.

**Testnet Safe `addConsumer` executed** `0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6`: the `addConsumer` transaction that authorizes the new FrozenVrfDraw `0x52fF19c5f85b3d184B1DCE3eF8Ce1b6E60c06456` on the VRF subscription (nonce 18, `safeTxHash` `0x198a3af1e251abc8fbcfcefe30ef5cc91954ee94747427c8d75854ff844269bb`) was executed on 20 December 2026 ([`0xe486df2b…`](https://sepolia.basescan.org/tx/0xe486df2b4666b5eb72653975febbaddcbd5970accc0f1f0f0b9984829ec4d69b), block 74341289). The new FrozenVrfDraw is now an active consumer of the subscription (3 consumers). Test USDC is not allow-listed on the new market (optional Safe files 2 and 3, not proposed). No real-chain smoke test has been run on the new market.

- **`SuperionFeeDistributor.onVerifierInactive`**: the notice used to call `_advance()` and then clear `checkedIn` for the epoch `_advance` returned. A removal that was itself the write closing the epoch therefore cleared the new empty epoch and left the leaver's weight in the epoch that had just closed. The leaver cannot claim (F-03), and a remaining checked-in verifier was paid half the pool instead of the whole pool.
- The notice now clears the current epoch first. If this same transaction already closed the previous epoch, and no verifier claim for that same epoch has paid yet, it also clears that just-closed epoch. That covers a second removal in the same settlement, including when `suspendForMissedDuty` advanced first. A past epoch closed by an earlier transaction stays frozen. A verifier claim for the just-closed epoch in the same transaction also freezes that epoch, so a later notice cannot shrink a denominator that claim already used. A claim for a different epoch does not freeze it.
- Tests: the suspected-bug case in `test/coverage-gaps-2026-12-16.test.js` now expects the stayer to receive the whole pool. `test/on-verifier-inactive-epoch-boundary.test.js` covers mid-epoch exit, exact boundary, several epoch lengths with no poke, zero remaining check-in weight, re-check-in after the ban, two slash removals in one call, exit after a previous transaction already closed the epoch, and same-transaction claims of an older epoch and of the just-closed epoch.
- Bytecode (EIP-170 limit 24,576): market 24,357 B (unchanged, margin 219), seats 15,094 B (unchanged), fee distributor 10,721 B (was 10,495; margin 13,855). Full suite **506 passing, 0 failing**.

## v3 — 14 December — four audit fixes (Base Sepolia testnet)

Deployed on **Base Sepolia only** (chain id 84532) on 14 December 2026 from commit [`a2c3113`](https://github.com/SuperionProtocol/superion-contracts-v3/commit/a2c31137e963aed7bd4bac90db8954382c9f39f0). **Not audited. No external audit has been done. Nothing on Base mainnet.** The 7 December 2026 Base Sepolia deployment stays on-chain and is no longer the active stack.

`eth_getCode` on `https://sepolia.base.org` (16 December 2026, block 72,591,760) returned code at each address. Runtime size: market 24,357 bytes, MissionTerms 6,238, FrozenVrfDraw 7,311, timelock 8,590, staking 13,046, seats 15,094, fee distributor 10,495.

| Contract | Address |
|---|---|
| SuperionJobMarketplaceV3 | [`0x3bF1e0ae8a6fa1B805Bc190881f5ee07E6cf6944`](https://sepolia.basescan.org/address/0x3bF1e0ae8a6fa1B805Bc190881f5ee07E6cf6944#code) |
| MissionTerms (created by the market) | [`0x34014CF80335bB6b207eFD5eb4925638E45820D5`](https://sepolia.basescan.org/address/0x34014CF80335bB6b207eFD5eb4925638E45820D5#code) |
| FrozenVrfDraw (created by the market) | [`0x6cC07e623B93Fa51bfD082eFB435fDC8A6903509`](https://sepolia.basescan.org/address/0x6cC07e623B93Fa51bfD082eFB435fDC8A6903509#code) |
| SuperionGovernanceTimelock (48 h) | [`0x28d694fC03F1bbB6dE87F60F356970B4BC1D0613`](https://sepolia.basescan.org/address/0x28d694fC03F1bbB6dE87F60F356970B4BC1D0613#code) |
| SuperionStakingV2 (V3 stack instance) | [`0x0843c235E3C13EA77B3C673FeCACe09e62F52dDf`](https://sepolia.basescan.org/address/0x0843c235E3C13EA77B3C673FeCACe09e62F52dDf#code) |
| SuperionMarketV3Seats (delegatecall module) | [`0x4df20f13C9ACd707bfdC9cA9c6f1c20F943359aB`](https://sepolia.basescan.org/address/0x4df20f13C9ACd707bfdC9cA9c6f1c20F943359aB#code) |
| SuperionFeeDistributor | [`0x75139663407C40396833FeD1640A1D0571De892C`](https://sepolia.basescan.org/address/0x75139663407C40396833FeD1640A1D0571De892C#code) |

Do not reuse `scripts/sepolia/deploy-v3-main-9dd5c20-2026-12-07-sepolia.cjs`: it still requires `noRevealPenaltyBps === 1000` and will refuse to run. The parameter set for this redeploy is `MARKETPLACE_V3_PARAMS_FULL_TESTNET_2026_11_29` in `scripts/v3/config.cjs` (`noRevealPenaltyBps` 10000 and `noCommitPenaltyBps` 10000). The historical fixture `MARKETPLACE_V3_PARAMS_TESTNET` stays at 1000 / 0 so the older suites keep their numbers. Full suite **478 passing, 0 failing**.

1. **Jury liveness** (`MissionTerms`, `SuperionJobMarketplaceV3._processRound` / `_settle`, `SuperionMarketV3Seats.emergencyRelease`, `SuperionFeeDistributor.suspendForMissedDuty`).
   - `noRevealPenaltyBps` may now be 0..10000 (was capped at 2500). 10000 is the full duty penalty. The timelock sets it with `terms.setParams`, the same admin path as every other mission rule. The mainnet proposal and the full testnet set use 10000.
   - New `noCommitPenaltyBps` (same range) charges a selected juror who never commits. 0 is off (the historical fixture). 10000 is the full duty penalty. If that slash leaves them registered, `suspendForMissedDuty` blocks fee-pool check-in for `inactivityEpochs`. If it drops the bond under the minimum, the existing removal path notifies the fee module (F-02).
   - Round-0 `emergencyRelease` charges those same two penalties. **F2 is unchanged:** the provider is still paid, the provider stake is still unlocked, the creator is still not refunded, and revealing jurors still receive the vote fee. A missing jury is not a refund.
   - A dispute with no majority still goes to the Safe, and anyone can `emergencyRelease` after 30 days of active time. It cannot sit open forever. Withholding or skipping the commit is no longer free.
   - A juror who was replaced before the commit deadline is still not penalized (they are off the committee).

2. **assignJob squatting** (`SuperionMarketV3Seats.assignJob`, `releaseUndelivered`, `reclaimExpired`). The bodies moved to the seats module so the market stays under EIP-170.
   - `assignJob` reverts `JobTooLarge` when the job's SUPER value is above the **live** verifier-stake cap.
   - `ASSIGN_GRACE` is 1 day. Until then the creator cannot cancel an assignment that has no delivery (the provider has that long to submit). After it, `releaseUndelivered(jobId, true)` refunds the creator and `releaseUndelivered(jobId, false)` reopens the job. Both forfeit the provider's locked stake (slashed and burned).
   - `reclaimExpired` (after the job deadline) also forfeits that stake. Waiting for the deadline does not give it back.
   - Trade-off: a client can forfeit a provider who has not submitted once the grace has passed, including on a job whose deadline is longer than one day. Submitting the result (status `Completed`) closes that path. The alternative, leaving the escrow frozen for up to 365 days, is the bug this closes.

3. **Stake cap and failed appeals** (`SuperionJobMarketplaceV3._openDraw`, `_settle`).
   - The cap is checked again at `assignJob`. An appeal whose job is above the live cap does not seat a jury: the draw is failed on purpose.
   - If the appeal committee is empty at settlement (draw failed, or the cap check above), the appeal bond is returned to the appellant. A seated appeal round that has no winning votes still forfeits the remainder, as before.
   - The appeal-timeout path still pays the round-0 outcome (the provider, when that outcome was valid). Only the bond that could not buy a jury comes back.

4. **Time-weighted verifier fees** (`SuperionFeeDistributor.checkIn`).
   - A check-in in the first half of the epoch records the full bond. That keeps a check-in a few seconds after the epoch opens equal to the bond, which is what the existing fee tests measure.
   - A check-in in the second half records `bond * secondsLeft / epochSpan`. A last-block check-in is about `bond / span`, not a full share of the pool.
   - Checking in again keeps the larger weight, so a later call cannot erase an earlier one.
   - Trade-off: someone who checks in just before the midpoint still receives a full bond-weight. They have to be registered for half the epoch (3.5 days at the default 7-day length), which is the capital cost the last-block snipe did not pay.

Bytecode (EIP-170 limit 24,576), this source: market 24,357 (margin 219; the 7 December deployment was 24,031, margin 545), seats 15,094 (margin 9,482), fee distributor 10,495, MissionTerms 6,238. All deployable.

## v3-local — 3 December — residual exit after a slash keeps the original suspension (LOCAL ONLY)

Nothing deployed. No mainnet. Not audited.

- **Follow-up to F-02 (`SuperionMarketV3Seats.exitVerifier`)**: `onVerifierInactive` runs only when this call removes the verifier from the registry. A slash already notified the fee module. Unlocking the leftover bond later, including after other duties kept `exitVerifier` reverting `StakeReserved`, does not start a new `inactivityEpochs` ban. A voluntary exit of a verifier who is still listed still notifies.
- Marketplace runtime bytecode stays 24,031 B (EIP-170 margin 545). Seats runtime 11,274 B (was 11,264; margin 13,302).

## v3-local — 3 December — F-02 slash removal notifies the fee module (LOCAL ONLY)

Nothing deployed. No mainnet. Not audited.

- **F-02 (`SuperionJobMarketplaceV3._penalize`)**: when a slash drops a verifier's bond under the current minimum stake, the existing registry removal now calls `SuperionFeeDistributor.onVerifierInactive`, the same notice `exitVerifier` already sends. Current-epoch weight goes to 0 and check-in is refused for `inactivityEpochs`. A slash that leaves the verifier registered does not notify. A pure no-show is still not penalized and not suspended. A commit without a reveal still pays only the small penalty; the fee module hears about it only when that penalty also removes the verifier. `verifierClaimable` still requires registration at claim time (F-03, unchanged). The marketplace constructor calls `feeDistributor`, so that address cannot be zero.
- **Comment**: `SuperionFeeDistributor` no longer says a missed reveal is reported at settlement. That suspension was removed on 29 November 2026 (test C2).
- Tests: `test/audit-f02-slash-fee-2026-12-03.test.js` (5 new). The minimum-bond no-reveal case in `test/verifier-absent-replace.test.js` now expects the fee notice, because the bond falls under the minimum. Full suite **464 passing, 0 failing**. Bytecode (EIP-170 24,576): market 24,031 B (was 23,925; margin 545). Seats unchanged at 11,264 B.

## v3-hardened-f1f2 — 3 December — F1 + F2 merged and Base Sepolia redeploy

Commit [`a622955`](https://github.com/SuperionProtocol/superion-contracts-v3/commit/a622955632bc94d962a8d377e408a8a7d51ea9c0) on `main`. **Base Sepolia only (84532). Not audited. No mainnet.**

- **F1 (`SuperionGovernanceTimelock.updateMarket`)**: the call reverts `UpdateMarketWhileStaked(totalSupply)` while the shared staking contract still has stSUPER. Locked and unlocked stake are both covered, because a new operator could `lock` free stake and then `slash` it to itself. The supply is read from the staking address the current official market already reports (the candidate must match it). On revert, nothing changes: the current operator keeps `OPERATOR_ROLE`, and a same-batch `grantRole` to the new market cannot land. Unbonding and unclaimed rewards are not slashable. A market migration remains possible only once `totalSupply()` is zero. Marketplace bytecode is unchanged.
- **F2 (`SuperionMarketV3Seats.emergencyRelease`, round 0 only)**: when a delivered job reaches the 30-day silent-arbiter exit with no jury verdict, the provider is paid as a normal finalize (budget minus the frozen fee, same fee split), the provider stake is unlocked and not slashed, revealing jurors still receive their vote fee, and the challenge-bond remainder is forfeited to the provider. The creator is not refunded. This removes the free self-challenge (and the sockpuppet variant). Appeal-round `emergencyRelease`, jury majorities and an actual `arbitrate` decision are unchanged. No new storage variable.
- Tests: `test/audit-f1-f2-2026-12-03.test.js` (10 new). The round-0 case in `test/freeze-protections-2026-12-01.test.js` expects the new payout. Full suite **459 passing, 0 failing**. Bytecode (EIP-170 24,576): market 23,925 B (unchanged, margin 651), seats 11,264 B (was 10,889; margin 13,312), timelock 8,590 B (was 8,454; margin 15,986), staking 13,046 B (unchanged).

- Redeployed the whole V3 stack on **Base Sepolia only** on 3 December 2026 (see README, "Current Base Sepolia deployment — hardened V3 F1+F2"). Record: [`deployments/v3-hardened-f1f2-a622955-2026-12-03.baseSepolia.json`](deployments/v3-hardened-f1f2-a622955-2026-12-03.baseSepolia.json). Previous testnet stacks (including 2 December) are unchanged on-chain and obsolete for pilots. Nothing on Base mainnet. VRF ownership transfer to the testnet Safe and USDC `setPaymentToken` remain pending Safe signatures ([`deployments/safe-v3-f1f2-2026-12-03/`](deployments/safe-v3-f1f2-2026-12-03/)).


## v3-hardened — 2 December — security review M1 + Base Sepolia redeploy

- **M1 (`SuperionGovernanceTimelock._execute`)**: `renounceRole` is filtered like `revokeRole` (same `(bytes32, address)`
  ABI shape). A scheduled `renounceRole(DEFAULT_ADMIN_ROLE, timelock)` now reverts `ProtectedRoleRevocation`
  (would freeze governance); `(OPERATOR_ROLE, officialMarket)` is refused too for consistency. Tests in
  `test/audit-h6-m7-h2-2026-12-02.test.js`. Full suite **449 passing, 0 failing**.
- Redeployed the whole V3 stack on **Base Sepolia only** (see README, "Current Base Sepolia deployment"). Previous
  testnet stacks are unchanged and obsolete. Nothing on Base mainnet.

## v3-freeze — 2 December (LOCAL ONLY) — Cursor audit H6 + M7 + H2

Nothing deployed, nothing pushed. Applied on branch `v3-freeze-2026-12-01` after Mensur confirmed the three governance hardenings from the Cursor audit of `superion-v3-audit`.

- **H6 (`SuperionGovernanceTimelock._execute`)**: `revokeRole` is now filtered as well as `grantRole`. `revokeRole(OPERATOR_ROLE, officialMarket)` reverts `ProtectedRoleRevocation` (would freeze lock/unlock/slash). `revokeRole(DEFAULT_ADMIN_ROLE, address(this))` is also blocked (would brick governance). Revoking `OPERATOR_ROLE` from a previous, no-longer-official market remains allowed. New public view `isProtectedRoleRevocation`.
- **M7 (`updateMarket`)**: when a previous official market exists, this same call atomically revokes its `OPERATOR_ROLE` on staking if the timelock is staking admin and the old market still holds the role (no bi-operator window). The new market still receives `OPERATOR_ROLE` via a later (or same-batch) `grantRole`. Constructor still forbids `officialMarket == address(0)`; if the timelock is not staking admin the revoke is skipped rather than reverting the switch. Settle or migrate open jobs on the old market before scheduling `updateMarket`.
- **H2 (`SuperionMarketV3Seats.setPaymentToken`)**: already enforced since the 1 December freeze (`token.code.length == 0` → `InvalidParams`, including EOAs). Comment only; no new state variable (DELEGATECALL mirror / M5 intact). Disabling a previously allowed ERC-20 (`allowed == false`) still works.
- Tests: `test/audit-h6-m7-h2-2026-12-02.test.js` (6 new) plus the existing `roles-guard` market-change case updated for the atomic revoke. Full suite **445 passing, 0 failing** (`test-results-audit-h6-m7-h2-2026-12-02.log`). Bytecode (EIP-170 24,576): timelock 8,454 B, staking 13,046 B (unchanged), market 23,925 B (unchanged), seats 10,889 B (unchanged).

## v3-freeze — 1 December (LOCAL ONLY) — Cursor audit C1 + H3

Nothing deployed, nothing pushed. Applied on branch `v3-freeze-2026-12-01` after Mensur confirmed the two small code locks from the Cursor audit of `superion-v3-audit`.

- **C1 (`SuperionStakingV2`)**: `depositRewards` reverts `QueueRecipientNotSet` when `totalSupply() == 0` and `queueRecipient == address(0)`. A leftover `queuedRewards` (dust requeued as the last staker leaves) also blocks the first `stake` until the admin calls `setQueueRecipient` (which flushes the file). Constructor and storage layout unchanged. The 1-wei capture is closed.
- **H3 (`SuperionMarketV3Seats.setPaymentToken`)**: new public `constant MAX_SUPER_PER_UNIT = 1e24` (no storage slot, DELEGATECALL mirror / M5 intact). `setPaymentToken` reverts `InvalidParams` if `allowed && superPerUnit > MAX_SUPER_PER_UNIT`. 1e24 is far above realistic USDC(6)→SUPER(18) rates (1e12 / 1e15 / 1e18) and keeps `feesFromBond * r` well below `2^256-1` for any budget reachable with finite verifier stake.
- Tests: `test/audit-c1-h3-2026-12-01.test.js` plus updates to the staking queued / requeue / dust / reward-accounting suites. Full suite **439 passing, 0 failing** (`test-results-audit-c1-h3-2026-12-01.log`). Bytecode (EIP-170 24,576): staking 13,046 B, market 23,925 B (unchanged), seats 10,889 B.

## v3-freeze — 1 December (LOCAL ONLY, not deployed, not audited) — four protections before freezing V3

Nothing deployed (no testnet, no mainnet), nothing pushed. Branch `v3-freeze-2026-12-01`.

- **Bounded pause** (`pause`, `unpause`, new permissionless `unpauseIfExpired`): a pause *episode* lasts at most
  `MAX_PAUSE_DURATION` = 14 days (wall clock) after its first pause; then anyone can unpause. Unpausing and re-pausing
  quickly does NOT reset the 14 days. After a full episode no new pause is accepted before `PAUSE_COOLDOWN` = 2 days of
  unpaused time (user grace window). Short pause/unpause cycles inside one episode work as before (same clock anchor).
  New getters `pauseEpisodeStart`, `lastUnpause`; error `PauseCooldown`; event `PauseExpired`.
- **Arbiter safety exit** (`emergencyRelease(jobId)`, permissionless): only after `ARBITER_TIMEOUT` = 30 days of ACTIVE
  time (pauses excluded) in `Phase.Arbitration` with no arbiter decision; blocked while paused. Appeal round: the round-0
  jury outcome is applied exactly as `arbitrate(jobId, outcomeValid)` would. Round 0 (draw failed / no majority): neutral
  unwind, nobody penalized: creator refunded, provider stake unlocked, revealing jurors paid their vote fee, challenger gets
  the bond remainder; status `Refunded`. The arbiter keeps priority until someone calls it. New getter `arbitrationSince`,
  event `ArbiterTimedOut`.
- **Pull fallback for payouts**: every outgoing payment to a person (provider payout, creator refund/cancel, juror fees and
  rewards, challenger/appellant/provider bond remainders, challenger slash share) first tries a direct transfer; if it fails
  (e.g. USDC address blacklisted by Circle) the amount is credited to `pendingWithdrawals[token][account]` (event
  `PaymentDeferred`) and the settlement completes. `withdraw(token)` pays msg.sender only (never redirected). Transfers to
  the fee module stay strict. Treasury share was already pull-protected in `SuperionFeeDistributor`.
- **Fee split aligned** (`scripts/v3/config.cjs`): new `FEE_SPLIT_2026_11_26` = 10 % fee = 5 % company + 2.5 % active
  verifiers + 2 % stakers + 0.5 % burn; `MARKETPLACE_V3_PARAMS_MAINNET_PROPOSAL` now uses it (was 2.5 % fee / 40 % burn /
  0 treasury / 0 verifiers). The historical test fixture `MARKETPLACE_V3_PARAMS_TESTNET` is unchanged (used by ~400 tests).
- EIP-170: `setPaymentToken`, `exitVerifier`, `pause`, `unpause` bodies moved verbatim to `SuperionMarketV3Seats` (same ABI
  through market stubs, same roles/events). Market runtime 23,925 B (limit 24,576), module 10,814 B. Storage: 4 new
  variables appended at the end of `MarketV3Base` and mirrored in the module (layout test passes).
- Tests: `test/freeze-protections-2026-12-01.test.js` (20 new) + `contracts/test/MockUSDCBlacklist.sol`. Full suite
  **433 passing, 0 failing** (`test-results-freeze-2026-12-01.log`). Slither: `slither-2026-12-01.txt/json` (triaged, see
  `FREEZE-2026-12-01-FR.md`).

## v3.2-usdc — 25 November (published) — USDC payment market on Base Sepolia

Base Sepolia testnet only, not audited. Deployed 21 November; USDC allow-listed through the timelock on 24 November.

- `SuperionJobMarketplaceV3`: `createJobWithToken`, `setPaymentToken` (admin / timelock only), `maxJobBudgetForToken`,
  per-job payment token and frozen SUPER budget, events `JobPaymentTokenSet` and `PaymentTokenUpdated`, error
  `TokenNotAllowed`, immutable `fallbackTreasury` (USDC fee goes there when the job's frozen treasury is the zero address).
- Job amounts, fees and refunds of a USDC job are paid in USDC; stake, bonds, vote fees, slashing and burn stay in SUPER.
- `_settle` split into smaller internal functions (`_slashAndReimburse`) to stay under the contract size limit; market runtime
  size is now 24,411 bytes (limit 24,576).
- New `contracts/test/MockUSDC.sol` (6-decimal mock and a fee-on-transfer mock) and `test/usdc-payment.test.js` (9 tests).
- New deployment record `deployments/v3-usdc.baseSepolia.json` (market `0x51B8E5813442EbA9668d713c10527De45a1Cbe79`).
- Tests: 351 passing in the V3 stack suite (342 before + 9 USDC). Bytecode of the deployed market matches the sources here.
- The Solidity sources of the other contracts are unchanged from the previous release.

## v3-trois-limites-sepolia-2026-11-10 — Base Sepolia release

Deployed on Base Sepolia on 10 November; end-to-end dispute with Chainlink VRF fulfillment run on 11 November.
Addresses, bytecode check and smoke-test transactions: see [README](README.md).

### Randomness and committee draw
- New `FrozenVrfDraw` engine (created by the market): at challenge time the eligible candidate list is frozen and
  snapshotted, and exactly one Chainlink VRF v2.5 request is made (native payment, `callbackGasLimit` 2,500,000,
  3 confirmations). The committee is drawn from the frozen list once the random word arrives; replays are ignored and
  there is no re-request. A failed or missing fulfillment leaves the dispute to Safe arbitration.
- This replaces the future-blockhash entropy of the `audit-v3-snapshot-1` version.
- The draw can skip up to 40 verifiers that are already busy (previously 10) before falling back to Safe arbitration.
- Unselected candidates can release themselves (`releaseCandidate`) once the draw result is public and then exit;
  selected jurors stay locked until their round settles.
- A selected juror who was slashed in another dispute in the meantime is still seated; the slash is still paid.

### Mission terms and collateral
- New `MissionTerms` module (created by the market): append-only parameter versions; every job is bound to the
  version in force at creation, and disputes and appeals use that version. `setParams` / `setFees` moved there,
  still restricted to the market admin.
- Per-seat collateral reservation inside the verifier's locked registration stake, sized to the frozen maximum
  penalty of the dispute; released at the settlement of each round. The penalty is reserved only for drawn jurors,
  in the same transaction as the VRF result.
- Treasury address is frozen per job at creation. Default fee split for new jobs: 5 % fee = 2.5 % treasury,
  1.5 % stakers, 1 % burned. Existing jobs keep their frozen rates.

### Pause
- The market pause is an emergency freeze held by the testnet Safe (2-of-3), effective immediately. While paused,
  new activity, challenges, appeals, cancellations, `resolveDispute` and Safe arbitration are refused; all protected
  windows, including voting windows, are frozen and resume afterwards. Only `finalizeJob` / `finalizeDispute` whose
  window had already ended before the pause can still pay out.

### Governance
- New `SuperionGovernanceTimelock` (OpenZeppelin `TimelockController` with a 48 h floor). Admin roles of the market
  and staking go to the timelock only; other roles to the official Safe only; the staking operator role can only be
  the official market (`updateMarket`, 48 h). The deployer renounces all roles.
- New `SafeLocalGuard` installed on the testnet Safe: refuses threshold < 2, fewer than 2 owners, modules,
  removing or replacing the guard, fallback-handler changes and DELEGATECALL.

### Staking (`SuperionStakingV2`, new instance for the V3 stack)
- Rounding remainders are tracked per account.
- Rewards withheld during the eligibility delay are re-queued to the next reward deposit.

### Code missions
- New `CodeMissionSuites` module: frozen commitments to test suites for code missions; hidden checks that are never
  revealed do not count against the provider (`hiddenChecksStatus`). The contract does not run tests.

### Certificate registry
- `CertificateRegistry` v2 added under `certificates/` (separate Hardhat project) and deployed on Base Sepolia,
  admin = testnet Safe, three demo issuers with fictional documents.

### Tests
- 342 passing in the V3 stack suite (23 files) + 30 passing in `certificates/` = **372 passing, 0 failing**
  from a clean `npm ci` on 11 November. The V2.1 unit tests of the internal project are not included in this
  repository; the V2.1 re-draw reproduction test is.

### Repository
- `hardhat.sepolia.cjs` (testnet deployment config, keys from environment variables only), `scripts/sepolia/`,
  `deployments/` records and `deployments/verify-args/` added.
- `deployments/v3.baseSepolia.json` (earlier V3 deployment from the snapshot) is kept for history; that deployment is superseded.
- `contracts/v3/CHANGELOG_V3.md` describes the snapshot design and is unchanged.

## audit-v3-snapshot-1 — 3 November

First public snapshot (commit `5036bd8`): `SuperionJobMarketplaceV3` with blockhash-based committee draw,
21 tests. Kept unchanged under the tag `audit-v3-snapshot-1`.

## 2026-11-29: absent verifier rule (LOCAL ONLY, not deployed, not audited)
- A juror who does not vote is no longer slashed nor suspended from the active-verifier fee pool; it only gets no vote fee (`VerifierAbsent` event).
- New mission parameter `responseWindow` (default 600 s, bounds 300 s .. 1 day): a seated juror must commit before `seatDeadline`.
- `replaceAbsent(jobId, seat)` / `seatReplacement(jobId)`: permissionless VRF replacement (size-1 draw on the same FrozenVrfDraw engine,
  keys >= 2), excluding everyone who sat on the job and the parties; at most committee-size requests per round; one pending at a time.
- Jury seating code moved to the delegatecall-only module `SuperionMarketV3Seats` (EIP-170); storage moved verbatim to `MarketV3Base`
  (layout unchanged, 3 mappings appended; checked by test). Market constructor takes the module address as a new last argument.
- Overturned-majority slash (appeal) unchanged. Tests: 399 passing (382 before + 17 new; 18 old tests updated).

## 2026-11-29 (v2): small no-reveal penalty, 2 h response window, replace keeper (LOCAL ONLY, not deployed, not audited)
- New mission parameter `noRevealPenaltyBps` (default 1000 = 10 % of the dispute's duty penalty, max 2500, 0 = off), bound per mission.
  Only a juror who COMMITTED but never REVEALED pays it (VerifierPenalized, burned like other slashes). No fee-pool suspension.
  Pure no-shows (no commit) still lose nothing. The global registry rule still applies (bond below min stake => leaves the list).
- Config default `responseWindow` = 7200 s (2 h, Mensur 29 Nov 14:40); bounds unchanged (5 min .. 1 day); 600 s for fast testnet tests.
  A replacement needs `voteCommitWindow > responseWindow` (recommended >= 2 x, e.g. 4 h for 2 h). Testnet config still has 150 s.
- `scripts/keeper/replace-keeper.cjs`: keeper bot (ethers v6), env-only config, dry-run, chain allow-list (default 31337),
  simulate-before-send. `scripts/keeper/e2e-local.cjs`: end-to-end on a local Hardhat node (`keeper-e2e-2026-11-29.json`).
- Tests: 404 passing (382 before + 22 new; 18 old tests updated).
