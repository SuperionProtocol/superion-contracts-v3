# Changelog

All dates are 2026. Everything below is **Base Sepolia testnet only and not audited**. V3 is not deployed on Base mainnet.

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
