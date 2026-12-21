# Superion JobMarketplace V3 — Base Sepolia testnet release

> **Status: NOT AUDITED. No external audit has been done. Base Sepolia TESTNET only (chain id 84532). No mainnet deployment of V3.**
> Do not use these contracts with real funds.
>
> **Current deployment: 21 December 2026 payment-token provider stake on Base Sepolia** (chain id 84532), from commit [`4c5cb5a4`](https://github.com/SuperionProtocol/superion-contracts-v3/commit/4c5cb5a4f227c42a104ed319d2d6ae7fc8689538) (merge of PR #11). This is testnet only. It is not a mainnet deployment. The 20 December 2026, 14 December 2026 and 7 December 2026 contracts remain on-chain as history. See [`CHANGELOG.md`](CHANGELOG.md) (payment-token provider stake) and the address table below. The parameter set in source is `MARKETPLACE_V3_PARAMS_FULL_TESTNET_2026_11_29` (`noRevealPenaltyBps` and `noCommitPenaltyBps` both 10000). Do not reuse `scripts/sepolia/deploy-v3-main-9dd5c20-2026-12-07-sepolia.cjs` (it still requires `noRevealPenaltyBps === 1000`).
> The Base mainnet V2.1 contracts are **not** to be used for pilots; pilots run only on this Base Sepolia V3 stack
> until an audited mainnet deployment exists.

Superion is a verified-work marketplace on Base. A client (creator) posts a job paid in SUPER (or, in the USDC market
described below, in testnet USDC), a staked provider
delivers it, and anyone can challenge the result during a challenge period. A challenged job goes to a committee of
staked verifiers drawn at random (Chainlink VRF v2.5 on Base Sepolia, stake-weighted, without replacement, parties
excluded) who vote with commit/reveal. One appeal round with a larger, disjoint committee is possible. The arbiter role
is held by a 2-of-3 Safe; parameter, role and admin changes go through a 48-hour timelock.

This repository also contains the `CertificateRegistry` v2 contract (on-chain registry of document hashes for
vocational certificates and internship attestations), deployed on Base Sepolia with **fictional demo documents only**.

The previous snapshot of this repository (3 November 2026, earlier V3 design with blockhash randomness) is kept
unchanged under the tag [`audit-v3-snapshot-1`](https://github.com/SuperionProtocol/superion-contracts-v3/tree/audit-v3-snapshot-1).
See [`CHANGELOG.md`](CHANGELOG.md) for what changed since then.

## Current Base Sepolia deployment — payment-token provider stake (21 December 2026)

> **NOT AUDITED. No external audit has been done. Base Sepolia TESTNET only (chain id 84532). No V3 contract is deployed on Base mainnet.**

**Active deployment:** the payment-token provider stake change of **21 December 2026** (PR #11), source commit [`4c5cb5a4`](https://github.com/SuperionProtocol/superion-contracts-v3/commit/4c5cb5a4f227c42a104ed319d2d6ae7fc8689538) on `main`.
For a job paid in a non-SUPER token, `assignJob` escrows `providerStakeBps` of the job `budget` in that payment token (the provider must `approve` the market). SUPER jobs still lock SUPER in `SuperionStakingV2`. Happy-path settlement returns that payment-token stake; a timeout or undelivered release forfeits it to the fee-distributor buyback reserve, because USDC has no `burn()`. The 20 December `onVerifierInactive` fix and the 14 December audit fixes are included. The 20 December, 14 December and 7 December contracts stay on-chain as history.

`npx hardhat test` on this source: **513 passing, 0 failing**. The seven contracts below were deployed on Base Sepolia on 21 December 2026 (first deploy block timestamp `2026-12-21T00:54:21Z`, 01:54 Zurich time) by `0xE60322A5543C2bAD26115053B586d9679F4A939f` and all seven are verified on Basescan.

| Contract | Source | Address | Block | Deployment tx |
|---|---|---|---|---|
| SuperionJobMarketplaceV3 | `contracts/v3/SuperionJobMarketplaceV3.sol` | [`0x9B5f771fB27620B58bd0Cd5B87c87C3A0f7FB571`](https://sepolia.basescan.org/address/0x9B5f771fB27620B58bd0Cd5B87c87C3A0f7FB571#code) | 74462972 | [`0x92c59d2e…`](https://sepolia.basescan.org/tx/0x92c59d2e4c4b4cb2235c119ab0b29561678343a5e49e73f0217c5c425e7e239d) |
| SuperionMarketV3Seats (delegatecall module) | `contracts/v3/SuperionMarketV3Seats.sol` | [`0x719A3685d2eD08b91e1B7a39f0BC70B7f7D5d04A`](https://sepolia.basescan.org/address/0x719A3685d2eD08b91e1B7a39f0BC70B7f7D5d04A#code) | 74462962 | [`0x39dd1a34…`](https://sepolia.basescan.org/tx/0x39dd1a34ee9997deeccd4595949e224573165a802ca9c5edcf031c74f1584cfa) |
| SuperionStakingV2 (V3 stack instance) | `contracts/v2/SuperionStakingV2.sol` | [`0xf16C320390Ee9da5F7B0d4Dc7606C9b3398FeB8e`](https://sepolia.basescan.org/address/0xf16C320390Ee9da5F7B0d4Dc7606C9b3398FeB8e#code) | 74462961 | [`0x4660d8b8…`](https://sepolia.basescan.org/tx/0x4660d8b8edbc6875d6628d1e16bc0d7b4dafdab125f967f5e5457ae26c86749c) |
| SuperionFeeDistributor | `contracts/fees/SuperionFeeDistributor.sol` | [`0x3067Fc09Be06f20Fa3d43e3b4e749D4573eBe742`](https://sepolia.basescan.org/address/0x3067Fc09Be06f20Fa3d43e3b4e749D4573eBe742#code) | 74462964 | [`0x63cb0356…`](https://sepolia.basescan.org/tx/0x63cb0356c79ab9a286f7e04763cf625e0d60ede8f1bbd7d4956adb036cc62547) |
| SuperionGovernanceTimelock (48 h) | `contracts/governance/SuperionGovernanceTimelock.sol` | [`0xf9e9B32B3b53d1D78Fe3B670a06e2E3808fCF487`](https://sepolia.basescan.org/address/0xf9e9B32B3b53d1D78Fe3B670a06e2E3808fCF487#code) | 74462970 | [`0xf3f60510…`](https://sepolia.basescan.org/tx/0xf3f6051090be8d8bc8012a84280dab8a82c79d7c3eef402cbcf89c56b3ceaa99) |
| FrozenVrfDraw (created by the market) | `contracts/vrf/FrozenVrfDraw.sol` | [`0xDD6A852301B03EC7B761C5da9Af5960B85C63307`](https://sepolia.basescan.org/address/0xDD6A852301B03EC7B761C5da9Af5960B85C63307#code) | 74462972 | created by [`0x92c59d2e…`](https://sepolia.basescan.org/tx/0x92c59d2e4c4b4cb2235c119ab0b29561678343a5e49e73f0217c5c425e7e239d) |
| MissionTerms (created by the market) | `contracts/terms/MissionTerms.sol` | [`0x59cAbf9d8EdbB194F464d31D8Eae5d5749a2D213`](https://sepolia.basescan.org/address/0x59cAbf9d8EdbB194F464d31D8Eae5d5749a2D213#code) | 74462972 | created by [`0x92c59d2e…`](https://sepolia.basescan.org/tx/0x92c59d2e4c4b4cb2235c119ab0b29561678343a5e49e73f0217c5c425e7e239d) |

FrozenVrfDraw and MissionTerms are created by the market in the marketplace deployment, so their block is `deploy_marketplaceV3` (74462972).
SUPER (testnet) `0xf5a6F83CE27692A247C3B2d1b7e0a3C3234300b4` (18 decimals), Circle test USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e` (6 decimals), Chainlink VRF v2.5 coordinator `0x5C210eF41CD1a72de73bF76eC39637bB0d3d7BEE`. The deploy reuses the Chainlink VRF v2.5 subscription `55276630812469173447966174712859720565982661279887671969696340416538469381342` owned by the testnet Safe `0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6`.

Runtime size: market 23,820 bytes (EIP-170 limit 24,576, margin 756), seats 17,551, staking 13,046, fee distributor 10,721, timelock 8,590, FrozenVrfDraw 7,311, MissionTerms 6,238.

On-chain state checked read-only after deployment:
- market admin and treasury = the timelock; market `PAUSER_ROLE` / `ARBITER_ROLE` = testnet Safe `0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6`;
- staking admin = timelock, staking operator = market, staking `queueRecipient` = timelock;
- timelock `officialMarket` = market, min delay 172 800 s, proposer / executor / canceller = testnet Safe;
- market wiring: fee distributor, seats module, draw engine, MissionTerms and staking are the new contracts above; fee distributor `market`, `superToken` and `staking` point to the new market, SUPER and the new staking; MissionTerms `market` = new market;
- the deployer holds no role on any contract;
- parameters: `responseWindow` 600, `voteCommitWindow` 1200, `voteRevealWindow` 3600, `challengePeriod` 180, `appealWindow` 120, `arbitrationWindow` 3600, `providerStakeBps` 2000, `noRevealPenaltyBps` 10000, `noCommitPenaltyBps` 10000, fee 10 % (treasury 5000 / verifiers 2500 / burn 500), committee 3, appeal committee 5;
- test USDC is **not** allow-listed on this market yet (`allowed` false). On 21 December 2026 the testnet Safe scheduled `setPaymentToken` (Circle test USDC, allowed, maximum 3,000 USDC per job, 1 USDC = 1 SUPER) through the 48 h timelock ([`0x32908dfe…`](https://sepolia.basescan.org/tx/0x32908dfe43d93a171671acdd736f2cbda8c474c0d5736c25c6a709d78d3c4c60), block 74468579). The operation is pending and unlocks on **23 December 2026 at 02:13 CET / 01:13 UTC**;
- the VRF subscription owner is the testnet Safe. The new FrozenVrfDraw `0xDD6A852301B03EC7B761C5da9Af5960B85C63307` **is a consumer** of the subscription (see below).

**Testnet Safe `addConsumer` executed:** the `addConsumer` transaction that authorizes the new FrozenVrfDraw on the VRF subscription was executed by the testnet Safe on 21 December 2026 ([`0x2ed28d8d…`](https://sepolia.basescan.org/tx/0x2ed28d8d595113c7e25a0597f2aefb9ec0144538c066152935ff66ad4dd5a8ac), block 74467994). `getSubscription` on the VRF coordinator lists 4 consumers, including `0xDD6A852301B03EC7B761C5da9Af5960B85C63307`, so disputes on the new market can request a jury draw.

No real-chain smoke test is recorded in this repository for the new market.

## Previous Base Sepolia deployment — `onVerifierInactive` epoch-boundary fix (20 December 2026)

> Historical. Superseded by the 21 December 2026 payment-token provider stake redeploy above. Contracts remain on-chain but are obsolete for pilots.
> **NOT AUDITED. No external audit has been done. Base Sepolia TESTNET only (chain id 84532). No V3 contract is deployed on Base mainnet.**

**Deployment of 20 December 2026:** the `onVerifierInactive` epoch-boundary fix of **20 December 2026** (PR #9), source commit [`beed6258`](https://github.com/SuperionProtocol/superion-contracts-v3/commit/beed625803f39ef6d05b47dc21485c73ee942286) on `main`.
`SuperionFeeDistributor.onVerifierInactive` now also clears the leaver's check-in weight in an epoch that the same transaction has just closed ([`CHANGELOG.md`](CHANGELOG.md)). The 14 December audit fixes are included. The 14 December and 7 December contracts stay on-chain as history.

`npx hardhat test` on this source: **506 passing, 0 failing**. The seven contracts below were deployed on Base Sepolia on 20 December 2026 (`deployedAt` `2026-12-20T17:55:19.641Z`, 18:55 Zurich time) by `0xE60322A5543C2bAD26115053B586d9679F4A939f` and all seven are verified on Basescan ([`deployments/verify-args-onverifierinactive-beed6258-2026-12-20/result.json`](deployments/verify-args-onverifierinactive-beed6258-2026-12-20/result.json)).

| Contract | Source | Address | Block | Deployment tx |
|---|---|---|---|---|
| SuperionJobMarketplaceV3 | `contracts/v3/SuperionJobMarketplaceV3.sol` | [`0x1A8900b35685918B14B16D381EB68FbA69fE089D`](https://sepolia.basescan.org/address/0x1A8900b35685918B14B16D381EB68FbA69fE089D#code) | 74337273 | [`0x87fcc170…`](https://sepolia.basescan.org/tx/0x87fcc170f6c52c57da854922585e0c2472a542a41d768adc4deefb75ea9413e1) |
| SuperionMarketV3Seats (delegatecall module) | `contracts/v3/SuperionMarketV3Seats.sol` | [`0x6FF4283056367921eEE37F1E823AeB6a43008500`](https://sepolia.basescan.org/address/0x6FF4283056367921eEE37F1E823AeB6a43008500#code) | 74337263 | [`0x532ae143…`](https://sepolia.basescan.org/tx/0x532ae143ac3c64486bcb9548a09b905d939b6beb20b456c443848ab5c7e52e21) |
| SuperionStakingV2 (V3 stack instance) | `contracts/v2/SuperionStakingV2.sol` | [`0x38596314681b052c8ef386587b4633CF809ad680`](https://sepolia.basescan.org/address/0x38596314681b052c8ef386587b4633CF809ad680#code) | 74337257 | [`0x2e958a97…`](https://sepolia.basescan.org/tx/0x2e958a977f2a272a005afab68afc22e18ef6249b9d3f4c644803b95164d683dd) |
| SuperionFeeDistributor (PR #9 fix) | `contracts/fees/SuperionFeeDistributor.sol` | [`0x8536D22a63b59E61adB29fBc293dDd1B791F4Cc3`](https://sepolia.basescan.org/address/0x8536D22a63b59E61adB29fBc293dDd1B791F4Cc3#code) | 74337265 | [`0x0b0c726e…`](https://sepolia.basescan.org/tx/0x0b0c726e698ffe557fb9d004678695575927aa350f651905300b04d3903a1498) |
| SuperionGovernanceTimelock (48 h) | `contracts/governance/SuperionGovernanceTimelock.sol` | [`0x9e81532cC94A495BCC0EA697E26A422Fd9d89eF5`](https://sepolia.basescan.org/address/0x9e81532cC94A495BCC0EA697E26A422Fd9d89eF5#code) | 74337267 | [`0x5fa72291…`](https://sepolia.basescan.org/tx/0x5fa72291ed4d81bd476c536e69561d56938a4fda97b0eaecc02573a0a7bc30b8) |
| FrozenVrfDraw (created by the market) | `contracts/vrf/FrozenVrfDraw.sol` | [`0x52fF19c5f85b3d184B1DCE3eF8Ce1b6E60c06456`](https://sepolia.basescan.org/address/0x52fF19c5f85b3d184B1DCE3eF8Ce1b6E60c06456#code) | 74337273 | created by [`0x87fcc170…`](https://sepolia.basescan.org/tx/0x87fcc170f6c52c57da854922585e0c2472a542a41d768adc4deefb75ea9413e1) |
| MissionTerms (created by the market) | `contracts/terms/MissionTerms.sol` | [`0x72e30469111EF2A29F3c57758a763B1cF460E762`](https://sepolia.basescan.org/address/0x72e30469111EF2A29F3c57758a763B1cF460E762#code) | 74337273 | created by [`0x87fcc170…`](https://sepolia.basescan.org/tx/0x87fcc170f6c52c57da854922585e0c2472a542a41d768adc4deefb75ea9413e1) |

FrozenVrfDraw and MissionTerms are created by the market in the marketplace deployment, so their block is `deploy_marketplaceV3` (74337273).
SUPER (testnet) `0xf5a6F83CE27692A247C3B2d1b7e0a3C3234300b4`, Circle test USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, Chainlink VRF v2.5 coordinator `0x5C210eF41CD1a72de73bF76eC39637bB0d3d7BEE`. The deploy reuses the Chainlink VRF v2.5 subscription owned by the testnet Safe `0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6`.

Runtime size (block 74,338,612): market 24,357 bytes (EIP-170 limit 24,576, margin 219), seats 15,094, staking 13,046, fee distributor 10,721 (the 14 December fee distributor `0x7513…892C` is 10,495 bytes, so the PR #9 code is the one deployed), timelock 8,590, FrozenVrfDraw 7,311, MissionTerms 6,238. All seven on-chain runtime bytecodes match the artifacts compiled from `beed6258` outside the immutable slots, with identical metadata.

On-chain state checked read-only after deployment ([`deployments/v3-onverifierinactive-beed6258-2026-12-20.onchain-check.json`](deployments/v3-onverifierinactive-beed6258-2026-12-20.onchain-check.json), block 74337649, `allChecksOk` true):
- market admin and treasury = the timelock; market `PAUSER_ROLE` / `ARBITER_ROLE` = testnet Safe `0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6`;
- staking admin = timelock, staking operator = market, staking `queueRecipient` = timelock;
- timelock `officialMarket` = market, min delay 172 800 s, proposer / executor / canceller = testnet Safe;
- market wiring: fee distributor, seats module, draw engine, MissionTerms and staking are the new contracts above; fee distributor `market`, `superToken` and `staking` point to the new market, SUPER and the new staking; MissionTerms `market` = new market;
- the deployer holds no role on any contract;
- parameters: `responseWindow` 600, `voteCommitWindow` 1200, `voteRevealWindow` 3600, `challengePeriod` 180, `appealWindow` 120, `arbitrationWindow` 3600, `providerStakeBps` 2000, `noRevealPenaltyBps` 10000, `noCommitPenaltyBps` 10000, fee 10 % (treasury 5000 / verifiers 2500 / burn 500), committee 3, appeal committee 5;
- test USDC is **not** allow-listed on this market (`allowed` false). The optional Safe files 2 and 3 in [`deployments/safe-v3-onverifierinactive-beed6258-2026-12-20/`](deployments/safe-v3-onverifierinactive-beed6258-2026-12-20/) schedule and execute the USDC allow-list through the 48 h timelock; they have not been proposed;
- the VRF subscription owner is the testnet Safe. Its consumers were the 7 December draw engine `0xB88b…6321` and the 14 December draw engine `0x6cC0…3509`. The new FrozenVrfDraw `0x52fF19c5f85b3d184B1DCE3eF8Ce1b6E60c06456` **is now a consumer** of the subscription (see below).

**Testnet Safe `addConsumer` executed:** the `addConsumer` transaction that authorizes the new FrozenVrfDraw on the VRF subscription (Safe nonce 18, `safeTxHash` `0x198a3af1e251abc8fbcfcefe30ef5cc91954ee94747427c8d75854ff844269bb`, file [`deployments/safe-v3-onverifierinactive-beed6258-2026-12-20/1_safe_vrf_addconsumer_v3onvinactive.json`](deployments/safe-v3-onverifierinactive-beed6258-2026-12-20/1_safe_vrf_addconsumer_v3onvinactive.json)) was executed by the testnet Safe on 20 December 2026 ([`0xe486df2b…`](https://sepolia.basescan.org/tx/0xe486df2b4666b5eb72653975febbaddcbd5970accc0f1f0f0b9984829ec4d69b), block 74341289). `getSubscription` on the VRF coordinator lists 3 consumers, including `0x52fF19c5f85b3d184B1DCE3eF8Ce1b6E60c06456`, so disputes on the new market can request a jury draw.

Deployment record: [`deployments/v3-onverifierinactive-beed6258-2026-12-20.baseSepolia.json`](deployments/v3-onverifierinactive-beed6258-2026-12-20.baseSepolia.json). It includes the on-chain replay of the zero-supply reward-capture attack (timelock received 1 SUPER, attacker net gain 0). The deployment used 15 transactions and 0.000121611 ETH in fees. No real-chain smoke test has been run on the new market.

## Previous Base Sepolia deployment — audit fixes (14 December 2026)

> Historical. Superseded by the 21 December 2026 payment-token provider stake redeploy above. Contracts remain on-chain but are obsolete for pilots.
> **NOT AUDITED. No external audit has been done. Base Sepolia TESTNET only (chain id 84532). No V3 contract is deployed on Base mainnet.**

**Deployment of 14 December 2026:** the four audit fixes of **14 December 2026**, source commit [`a2c3113`](https://github.com/SuperionProtocol/superion-contracts-v3/commit/a2c31137e963aed7bd4bac90db8954382c9f39f0).
Jury liveness, assignment squatting, failed-appeal bond return, and time-weighted fee check-in are on this stack ([`CHANGELOG.md`](CHANGELOG.md)). The 7 December contracts stay on-chain as history.

`npx hardhat test` on this source: **478 passing, 0 failing**. On 16 December 2026, `eth_getCode` on `https://sepolia.base.org` (chain id 84532, block 72,591,760) returned code at every address below. Runtime size: market 24,357 bytes (EIP-170 limit 24,576, margin 219), seats 15,094, fee distributor 10,495, MissionTerms 6,238. Those four match the bytecode [`CHANGELOG.md`](CHANGELOG.md) records for this source. FrozenVrfDraw is 7,311 bytes, the timelock 8,590, and staking 13,046.

| Contract | Source | Address |
|---|---|---|
| SuperionJobMarketplaceV3 | `contracts/v3/SuperionJobMarketplaceV3.sol` | [`0x3bF1e0ae8a6fa1B805Bc190881f5ee07E6cf6944`](https://sepolia.basescan.org/address/0x3bF1e0ae8a6fa1B805Bc190881f5ee07E6cf6944#code) |
| MissionTerms (created by the market) | `contracts/terms/MissionTerms.sol` | [`0x34014CF80335bB6b207eFD5eb4925638E45820D5`](https://sepolia.basescan.org/address/0x34014CF80335bB6b207eFD5eb4925638E45820D5#code) |
| FrozenVrfDraw (created by the market) | `contracts/vrf/FrozenVrfDraw.sol` | [`0x6cC07e623B93Fa51bfD082eFB435fDC8A6903509`](https://sepolia.basescan.org/address/0x6cC07e623B93Fa51bfD082eFB435fDC8A6903509#code) |
| SuperionGovernanceTimelock (48 h) | `contracts/governance/SuperionGovernanceTimelock.sol` | [`0x28d694fC03F1bbB6dE87F60F356970B4BC1D0613`](https://sepolia.basescan.org/address/0x28d694fC03F1bbB6dE87F60F356970B4BC1D0613#code) |
| SuperionStakingV2 (V3 stack instance) | `contracts/v2/SuperionStakingV2.sol` | [`0x0843c235E3C13EA77B3C673FeCACe09e62F52dDf`](https://sepolia.basescan.org/address/0x0843c235E3C13EA77B3C673FeCACe09e62F52dDf#code) |
| SuperionMarketV3Seats (delegatecall module) | `contracts/v3/SuperionMarketV3Seats.sol` | [`0x4df20f13C9ACd707bfdC9cA9c6f1c20F943359aB`](https://sepolia.basescan.org/address/0x4df20f13C9ACd707bfdC9cA9c6f1c20F943359aB#code) |
| SuperionFeeDistributor | `contracts/fees/SuperionFeeDistributor.sol` | [`0x75139663407C40396833FeD1640A1D0571De892C`](https://sepolia.basescan.org/address/0x75139663407C40396833FeD1640A1D0571De892C#code) |

SUPER (testnet) `0xf5a6F83CE27692A247C3B2d1b7e0a3C3234300b4`, Circle test USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, Chainlink VRF v2.5 coordinator `0x5C210eF41CD1a72de73bF76eC39637bB0d3d7BEE`.

This check confirmed runtime code is present. It did not re-read roles, the VRF subscription consumer list, or Basescan verification. Do not reuse the 7 December deploy script for this stack. Earlier testnet deployments remain on-chain as history.

## Previous Base Sepolia deployment — V3 main (7 December 2026)

> Historical. Superseded by the 14 December 2026 audit-fix redeploy above. Sources for that day matched commit [`9dd5c20`](https://github.com/SuperionProtocol/superion-contracts-v3/commit/9dd5c200f9b10d492006299c5cd1629df19403bf) (**464** tests). Contracts remain on-chain but are obsolete for pilots.
> **NOT AUDITED. Base Sepolia TESTNET only (chain id 84532). No V3 contract is deployed on Base mainnet.**

**Deployment of 7 December 2026**, source commit [`9dd5c20`](https://github.com/SuperionProtocol/superion-contracts-v3/commit/9dd5c200f9b10d492006299c5cd1629df19403bf).
It redeploys the 3 December hardened stack (F1, F2, and the earlier freeze protections) together with the F-02 changes recorded in [`CHANGELOG.md`](CHANGELOG.md): a slash that removes a verifier notifies the fee module, and a later `exitVerifier` that only unlocks leftover bond keeps that suspension.

[`CHANGELOG.md`](CHANGELOG.md) records **464 passing, 0 failing** for this source. The seven contracts below were deployed on Base Sepolia on 7 December 2026 (`deployedAt` `2026-12-07T12:48:34.664Z`) by `0xE60322A5543C2bAD26115053B586d9679F4A939f` and are verified on Basescan ([`deployments/verify-args-main-2026-12-07/result.json`](deployments/verify-args-main-2026-12-07/result.json)). The deploy reuses the Chainlink VRF v2.5 subscription from the 3 December stack. At deployment the subscription owner was the testnet Safe. Earlier testnet deployments, including the 3 December stack, remain on-chain as history.

| Contract | Source | Address | Block |
|---|---|---|---|
| SuperionJobMarketplaceV3 | `contracts/v3/SuperionJobMarketplaceV3.sol` | [`0x06743Ac8B5318735e67eb256B62057e9dcD67AF6`](https://sepolia.basescan.org/address/0x06743Ac8B5318735e67eb256B62057e9dcD67AF6#code) | 68629253 |
| SuperionMarketV3Seats (delegatecall module) | `contracts/v3/SuperionMarketV3Seats.sol` | [`0x807601401f04f5D332C5e026397c80D82B492A95`](https://sepolia.basescan.org/address/0x807601401f04f5D332C5e026397c80D82B492A95#code) | 68629238 |
| SuperionStakingV2 (V3 stack instance) | `contracts/v2/SuperionStakingV2.sol` | [`0x9CC1401f7F59670cB8ce2Fc15655530dc12d9112`](https://sepolia.basescan.org/address/0x9CC1401f7F59670cB8ce2Fc15655530dc12d9112#code) | 68629232 |
| SuperionFeeDistributor | `contracts/fees/SuperionFeeDistributor.sol` | [`0xc8F0F44466610A14E406420A5A63E31517603ACf`](https://sepolia.basescan.org/address/0xc8F0F44466610A14E406420A5A63E31517603ACf#code) | 68629240 |
| SuperionGovernanceTimelock (48 h) | `contracts/governance/SuperionGovernanceTimelock.sol` | [`0xBD2BdAbDf79bfCe853908a88a9bDfF38585E2CE1`](https://sepolia.basescan.org/address/0xBD2BdAbDf79bfCe853908a88a9bDfF38585E2CE1#code) | 68629246 |
| FrozenVrfDraw (created by the market) | `contracts/vrf/FrozenVrfDraw.sol` | [`0xB88b908Ab4Bb0aDc520D0b6Ec6B7807d0a926321`](https://sepolia.basescan.org/address/0xB88b908Ab4Bb0aDc520D0b6Ec6B7807d0a926321#code) | 68629253 |
| MissionTerms (created by the market) | `contracts/terms/MissionTerms.sol` | [`0x2f045A2F049e83225e953ccc404dAE941C865f4E`](https://sepolia.basescan.org/address/0x2f045A2F049e83225e953ccc404dAE941C865f4E#code) | 68629253 |

FrozenVrfDraw and MissionTerms are created by the market in the marketplace deployment, so their block is `deploy_marketplaceV3` (68629253).
SUPER (testnet) `0xf5a6F83CE27692A247C3B2d1b7e0a3C3234300b4`, Circle test USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, Chainlink VRF v2.5 coordinator `0x5C210eF41CD1a72de73bF76eC39637bB0d3d7BEE`.

On-chain state checked read-only after deployment ([`deployments/v3-main-9dd5c20-2026-12-07.onchain-check.json`](deployments/v3-main-9dd5c20-2026-12-07.onchain-check.json), block 68630091):
- market admin and treasury = the timelock; market `PAUSER_ROLE` / `ARBITER_ROLE` = testnet Safe `0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6`;
- staking admin = timelock, staking operator = market, staking `queueRecipient` = timelock;
- timelock `officialMarket` = market, min delay 172 800 s, proposer / executor / canceller = testnet Safe;
  `isProtectedRoleRevocation` is true for (DEFAULT_ADMIN_ROLE, timelock) and (OPERATOR_ROLE, market);
- the deployer holds no role on any contract;
- the post-deployment check recorded test USDC with `allowed` false and max budget 0. On 9 December 2026 the testnet Safe enabled it on this market through the 48-hour timelock ([`0x3022f713…`](https://sepolia.basescan.org/tx/0x3022f713e460a91586f9fdb217a7c3eefc908779130ec412722d20a44608f7cd), block 69516005). The executed `setPaymentToken` matches [`deployments/safe-v3-main-2026-12-07/calldata-record.json`](deployments/safe-v3-main-2026-12-07/calldata-record.json) (same salt and `setPaymentToken` calldata): Circle test USDC, allowed, maximum 3,000 USDC per job, 1 USDC = 1 SUPER;
- in that check the VRF subscription owner was the testnet Safe and its only consumer was the 3 December draw engine `0xe9Eec80F220b843da3613dCa3991b444E306A3aA`. On 10 December 2026 the testnet Safe removed that consumer ([`0xa881c63f…`](https://sepolia.basescan.org/tx/0xa881c63fe352d071aa8762d1f434d16f7d1dcef50169cb9e42870c1539662318), block 69915508). The subscription now lists only this deployment's FrozenVrfDraw `0xB88b908Ab4Bb0aDc520D0b6Ec6B7807d0a926321`.

Deployment record: [`deployments/v3-main-9dd5c20-2026-12-07.baseSepolia.json`](deployments/v3-main-9dd5c20-2026-12-07.baseSepolia.json),
script `scripts/sepolia/deploy-v3-main-9dd5c20-2026-12-07-sepolia.cjs` (includes an on-chain replay of the
zero-supply reward-capture attack: attacker net gain 0). [`CHANGELOG.md`](CHANGELOG.md) records marketplace runtime bytecode **24,031 bytes** for this source (EIP-170 margin 545).
The sections below describe earlier testnet deployments, kept for history.

## Previous Base Sepolia deployment — hardened V3 F1+F2 (3 December 2026)

> Historical. Superseded by the 7 December 2026 redeploy above. Sources for that day matched commit [`a622955`](https://github.com/SuperionProtocol/superion-contracts-v3/commit/a622955632bc94d962a8d377e408a8a7d51ea9c0) (**459** tests). Contracts remain on-chain but are obsolete for pilots.
> **NOT AUDITED. Base Sepolia TESTNET only (chain id 84532). No V3 contract is deployed on Base mainnet.**

Hardened V3 of **3 December 2026** (commit [`a622955`](https://github.com/SuperionProtocol/superion-contracts-v3/commit/a622955632bc94d962a8d377e408a8a7d51ea9c0)).
Builds on the 2 December hardened stack (C1, H3, H6, M1 `renounceRole`, M7, H2 + 1 December freeze protections) and adds:

- **F1** — `SuperionGovernanceTimelock.updateMarket` reverts `UpdateMarketWhileStaked` while any stSUPER remains (`totalSupply() > 0`), so a Safe cannot swap the market operator and slash staked SUPER.
- **F2** — round-0 `emergencyRelease` after 30 days of silent jury/arbiter now pays the provider (normal finalize path) instead of refunding the creator.

Test suite at that commit: **459 passing, 0 failing** (`npx hardhat test`). The seven contracts below were deployed and verified on Base Sepolia on 3 December 2026. That redeploy superseded the earlier testnet deployments, including the 2 December stack.

| Contract | Source | Address | Block |
|---|---|---|---|
| SuperionJobMarketplaceV3 | `contracts/v3/SuperionJobMarketplaceV3.sol` | [`0xd3197110b68011321e0Cd90cB4a275EedEA88cc5`](https://sepolia.basescan.org/address/0xd3197110b68011321e0Cd90cB4a275EedEA88cc5#code) | 66713907 |
| SuperionMarketV3Seats (delegatecall module) | `contracts/v3/SuperionMarketV3Seats.sol` | [`0xaC91a73D8E39c3C9ed3cCF4b8BFaA44f4D382c17`](https://sepolia.basescan.org/address/0xaC91a73D8E39c3C9ed3cCF4b8BFaA44f4D382c17#code) | 66713897 |
| SuperionStakingV2 (V3 stack instance) | `contracts/v2/SuperionStakingV2.sol` | [`0x4ECf8bf7c920DF02cdc54862d639DE4CFC309Cb6`](https://sepolia.basescan.org/address/0x4ECf8bf7c920DF02cdc54862d639DE4CFC309Cb6#code) | 66713891 |
| SuperionFeeDistributor | `contracts/fees/SuperionFeeDistributor.sol` | [`0x7cd6e0505fab8A2E5Cb47F7AAf1A3C3928a91590`](https://sepolia.basescan.org/address/0x7cd6e0505fab8A2E5Cb47F7AAf1A3C3928a91590#code) | 66713899 |
| SuperionGovernanceTimelock (48 h) | `contracts/governance/SuperionGovernanceTimelock.sol` | [`0x4Ed5A244305cB86662C6F54d05B9cAa0E41F6f02`](https://sepolia.basescan.org/address/0x4Ed5A244305cB86662C6F54d05B9cAa0E41F6f02#code) | 66713905 |
| FrozenVrfDraw (created by the market) | `contracts/vrf/FrozenVrfDraw.sol` | [`0xe9Eec80F220b843da3613dCa3991b444E306A3aA`](https://sepolia.basescan.org/address/0xe9Eec80F220b843da3613dCa3991b444E306A3aA#code) | 66713907 |
| MissionTerms (created by the market) | `contracts/terms/MissionTerms.sol` | [`0x6d76cC0b33cfaaf364e31D9d6EF642E97e72C194`](https://sepolia.basescan.org/address/0x6d76cC0b33cfaaf364e31D9d6EF642E97e72C194#code) | 66713907 |

Deployed on 2026-12-03 by `0xE60322A5543C2bAD26115053B586d9679F4A939f`; all seven contracts are verified on Basescan.
SUPER (testnet) `0xf5a6F83CE27692A247C3B2d1b7e0a3C3234300b4`, Circle test USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e`, Chainlink VRF v2.5 coordinator `0x5C210eF41CD1a72de73bF76eC39637bB0d3d7BEE`.

On-chain state checked read-only after deployment ([`deployments/v3-hardened-f1f2-a622955-2026-12-03.onchain-check.json`](deployments/v3-hardened-f1f2-a622955-2026-12-03.onchain-check.json)):
- market admin and treasury = the timelock; market `PAUSER_ROLE` / `ARBITER_ROLE` = testnet Safe `0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6`;
- staking admin = timelock, staking operator = market, staking `queueRecipient` = timelock (required since C1);
- timelock `officialMarket` = market, min delay 172 800 s, proposer / executor / canceller = testnet Safe;
  `isProtectedRoleRevocation` is true for (DEFAULT_ADMIN_ROLE, timelock) and (OPERATOR_ROLE, market);
- the deployer holds no role on any contract;
- the post-deployment check recorded test USDC with `allowed` false on this market. Enabling it was left to the testnet Safe through the
  48-hour timelock (unsigned Safe Transaction Builder files in [`deployments/safe-v3-f1f2-2026-12-03/`](deployments/safe-v3-f1f2-2026-12-03/)).
  In that same check the VRF subscription was still owned by the deployer; file 1 in that folder requested the transfer to the testnet Safe.

Deployment record: [`deployments/v3-hardened-f1f2-a622955-2026-12-03.baseSepolia.json`](deployments/v3-hardened-f1f2-a622955-2026-12-03.baseSepolia.json),
script `scripts/sepolia/deploy-v3-hardened-f1f2-a622955-2026-12-03-sepolia.cjs` (includes an on-chain replay of the
zero-supply reward-capture attack: attacker net gain 0). Marketplace runtime bytecode **23,925 bytes** (EIP-170 margin 651).
The sections below describe earlier testnet deployments, kept for history.

## Previous Base Sepolia deployment — hardened V3 (2 December 2026)

> Historical. Superseded by the 3 December F1+F2 redeploy above. Sources for that day matched internal review commit `58f65c2` (**449** tests). Contracts remain on-chain but are obsolete for pilots.

| Contract | Address | Block |
|---|---|---|
| SuperionJobMarketplaceV3 | [`0x4d7ABFEBAB7bf637051C4D16BD69fDD067bdae3D`](https://sepolia.basescan.org/address/0x4d7ABFEBAB7bf637051C4D16BD69fDD067bdae3D#code) | 66539964 |
| SuperionMarketV3Seats | [`0xb4c392BA5C52bdDe9CDDdED3DBfC09abFbC69BB2`](https://sepolia.basescan.org/address/0xb4c392BA5C52bdDe9CDDdED3DBfC09abFbC69BB2#code) | 66539949 |
| SuperionStakingV2 | [`0x3a77Ff86089923848022B8805a080eC76009B764`](https://sepolia.basescan.org/address/0x3a77Ff86089923848022B8805a080eC76009B764#code) | 66539947 |
| SuperionFeeDistributor | [`0x339bD61BF27fe66873f593bF7e06e932B9d57E2c`](https://sepolia.basescan.org/address/0x339bD61BF27fe66873f593bF7e06e932B9d57E2c#code) | 66539955 |
| SuperionGovernanceTimelock | [`0x063Ad9C79F1027153047de564B646f9eB3048d54`](https://sepolia.basescan.org/address/0x063Ad9C79F1027153047de564B646f9eB3048d54#code) | 66539957 |
| FrozenVrfDraw | [`0x77654eAfe1e49457B67358a58eebc3493EEd5Df8`](https://sepolia.basescan.org/address/0x77654eAfe1e49457B67358a58eebc3493EEd5Df8#code) | 66539964 |
| MissionTerms | [`0x51E689761da3da235748a6228c03500eb42104F8`](https://sepolia.basescan.org/address/0x51E689761da3da235748a6228c03500eb42104F8#code) | 66539964 |

Record: [`deployments/v3-hardened-58f65c2-2026-12-02.baseSepolia.json`](deployments/v3-hardened-58f65c2-2026-12-02.baseSepolia.json), Safe files in [`deployments/safe-v3-hardened-2026-12-02/`](deployments/safe-v3-hardened-2026-12-02/).

## Base Sepolia deployment (10 November 2026)

| Contract | Source | Address |
|---|---|---|
| SuperionJobMarketplaceV3 | `contracts/v3/SuperionJobMarketplaceV3.sol` | [`0xdb2DE04836dC3773f86b351DFa62FE681982310D`](https://sepolia.basescan.org/address/0xdb2DE04836dC3773f86b351DFa62FE681982310D#code) |
| SuperionStakingV2 (V3 stack instance) | `contracts/v2/SuperionStakingV2.sol` | [`0x167Eb56De6409e26980C84Cd943ca8f9C8fE755E`](https://sepolia.basescan.org/address/0x167Eb56De6409e26980C84Cd943ca8f9C8fE755E#code) |
| FrozenVrfDraw (created by the market) | `contracts/vrf/FrozenVrfDraw.sol` | [`0xE9e24fD4A8F055C500Bf8582C6c393eCBEAeF738`](https://sepolia.basescan.org/address/0xE9e24fD4A8F055C500Bf8582C6c393eCBEAeF738#code) |
| MissionTerms (created by the market) | `contracts/terms/MissionTerms.sol` | [`0x61adD5e62AD52604Cf432dB9Cabc41c12ad4fCb8`](https://sepolia.basescan.org/address/0x61adD5e62AD52604Cf432dB9Cabc41c12ad4fCb8#code) |
| SuperionGovernanceTimelock (48 h) | `contracts/governance/SuperionGovernanceTimelock.sol` | [`0xCBbF2d82A30f74C447916312d7aD4E79cCA94b56`](https://sepolia.basescan.org/address/0xCBbF2d82A30f74C447916312d7aD4E79cCA94b56#code) |
| Safe guard (testnet Safe) | `contracts/governance/SafeLocalGuard.sol` | [`0x8B0Be82fB1F3b7405524AB3be6a8955ea78FED12`](https://sepolia.basescan.org/address/0x8B0Be82fB1F3b7405524AB3be6a8955ea78FED12#code) |
| Safe guard setup helper | `contracts/deploy/SafeGuardSetupHelper.sol` | [`0x016C99e331Ae37705F15a1812871946Eac8f86Bd`](https://sepolia.basescan.org/address/0x016C99e331Ae37705F15a1812871946Eac8f86Bd#code) |
| CertificateRegistry v2 | `certificates/contracts/CertificateRegistry.sol` | [`0xf6565b423aa574722D77e0b64E14413a96a5EFBd`](https://sepolia.basescan.org/address/0xf6565b423aa574722D77e0b64E14413a96a5EFBd#code) |
| Testnet Safe 2-of-3 (SafeL2 1.4.1) | official Safe contracts | [`0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6`](https://sepolia.basescan.org/address/0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6) |
| SUPER token (testnet) | `contracts/SuperionToken.sol` | [`0xf5a6F83CE27692A247C3B2d1b7e0a3C3234300b4`](https://sepolia.basescan.org/address/0xf5a6F83CE27692A247C3B2d1b7e0a3C3234300b4) |
| Chainlink VRF v2.5 coordinator (Base Sepolia) | Chainlink | [`0x5C210eF41CD1a72de73bF76eC39637bB0d3d7BEE`](https://sepolia.basescan.org/address/0x5C210eF41CD1a72de73bF76eC39637bB0d3d7BEE) |

Roles after deployment (read on-chain, `deployments/v3-roles-check.baseSepolia.json`): market admin = timelock;
market `PAUSER_ROLE` and `ARBITER_ROLE` = testnet Safe; staking admin = timelock, staking operator = market;
timelock proposer/executor/canceller = testnet Safe; registry admin = testnet Safe. The deployer account holds no role.
The testnet Safe is a separate contract from any mainnet Safe.

Deployment records: [`deployments/v3-trois-limites.baseSepolia.json`](deployments/v3-trois-limites.baseSepolia.json)
(constructor arguments, transactions, VRF configuration) and
[`certificates/deployments/certificats-v2.baseSepolia.json`](certificates/deployments/certificats-v2.baseSepolia.json).
Constructor arguments for explorer verification are in `deployments/verify-args/`.

### Bytecode check

The runtime bytecode compiled from this repository (clean `npm ci`, solc 0.8.24) was compared with `eth_getCode` on
`https://sepolia.base.org` for all eight contracts in the table above (market, staking, FrozenVrfDraw, MissionTerms,
timelock, guard, helper, CertificateRegistry). With only immutable references masked, every one matches byte for byte,
including the CBOR metadata hash, so the sources here are exactly the deployed sources.

### End-to-end smoke test (11 November 2026)

One full dispute was run on the deployed stack with throwaway test wallets (record:
[`deployments/v3-trois-limites.baseSepolia.smoke.json`](deployments/v3-trois-limites.baseSepolia.smoke.json)):

| Step | Transaction |
|---|---|
| Create job (100 test SUPER) | [`0x5fd0bfe8…`](https://sepolia.basescan.org/tx/0x5fd0bfe83f1530877f403e8fe54199a25decc3f0c4cd1871644726901f176c0f) |
| Challenge + VRF request (6 candidates, 3 seats) | [`0xeecf2024…`](https://sepolia.basescan.org/tx/0xeecf2024adb82cadf9d50dda80cd1a1e29713a8810555957797c2ed3c95ad48b) |
| Chainlink VRF fulfillment (~10 s after the request) | [`0x0de25427…`](https://sepolia.basescan.org/tx/0x0de2542717a873c608d0d93596a3e71acffe2b4c4c118c2042218671b5609c11) |
| Committee draw | [`0x926794fb…`](https://sepolia.basescan.org/tx/0x926794fb20280f54986558537ae23cd2e7850f07a1b6479023874460a60c2d7b) |
| Resolve dispute | [`0x9586cf76…`](https://sepolia.basescan.org/tx/0x9586cf76956746cb367ce1d0dcd95adb6e62161df579fa3e33da18101e5edc48) |
| Finalize dispute | [`0x00ea5e1a…`](https://sepolia.basescan.org/tx/0x00ea5e1acceae434d49dcc9b547edddafffdd8a967d6ac636888dd5c785a8f99) |

An earlier attempt on 10 November (`deployments/smoke-run1-2026-11-10.json`) requested randomness but was not
fulfilled within the draw window while the VRF subscription held a very small native balance; it is kept for completeness.

## USDC payment market (v3.2-usdc, Base Sepolia testnet)

This section describes the earlier 21–25 November 2026 testnet market, kept for history. It is **superseded** by the
later Base Sepolia redeploys. The active stack is the 21 December 2026 payment-token provider stake deployment (commit `4c5cb5a4`) in
"Current Base Sepolia deployment" above. The 7 December sources were commit `9dd5c20` (F1+F2, F-02, and the `exitVerifier` follow-up), which replaced the 25 November snapshot.

The November USDC-enabled market is deployed on Base Sepolia as `MarketplaceV3` at
[`0x51B8E5813442EbA9668d713c10527De45a1Cbe79`](https://sepolia.basescan.org/address/0x51B8E5813442EbA9668d713c10527De45a1Cbe79#code)
(deployment record: [`deployments/v3-usdc.baseSepolia.json`](deployments/v3-usdc.baseSepolia.json)). **Testnet only, not
audited.** The earlier SUPER-only market listed in the table above (`0xdb2D…310D`) is unchanged and kept for history.

What changed compared with the SUPER-only market:

- `createJobWithToken(paymentToken, budget, duration, jobURI)` lets a creator pay a job in an allow-listed ERC-20.
  `createJob` still pays in SUPER. The allow-list entry (`setPaymentToken`: allowed flag, maximum budget per job, SUPER per
  token unit) can only be set by the market admin, i.e. through the 48 h governance timelock.
- For a job paid in USDC, the job amount, the fee, and the provider stake (`providerStakeBps` of the USDC budget) are in USDC.
  The provider approves the market and `assignJob` pulls the stake into escrow. SUPER jobs still lock SUPER in `SuperionStakingV2`.
  Challenger bonds may still be posted in SUPER or in the payment token. Verifier deposits and juror penalties stay SUPER.
  Forfeited USDC stake is not burned (USDC has no `burn()`): timeout forfeits go entirely to the fee-distributor buyback reserve;
  a lost dispute splits the stake with the same bps as a SUPER slash and sends the remainder to that reserve.
  The configured SUPER-per-USDC rate still sizes the verifier-stake job cap and converts SUPER vote-fee reimbursements.
- If the frozen treasury of a job is the zero address, the USDC fee goes to `fallbackTreasury` (set to the market admin at
  construction, which is the timelock) so no USDC can get stuck.
- Tokens that are not allow-listed are refused (`TokenNotAllowed`). A fee-on-transfer token is covered by a test.

Status on Base Sepolia (read on chain): Circle's Base Sepolia USDC
(`0x036CbD53842c5426634e7929541eC2318f3dCF7e`) was allow-listed through the timelock on 24 November 2026
([`0xd207fd19…2255`](https://sepolia.basescan.org/tx/0xd207fd19e893ce72ccea02fb982c7742e17391011e51edc253b404c5d2ed2255),
executed by the testnet Safe). The configured maximum is 3,000 USDC per job at 1 USDC = 1 SUPER. The record in
`deployments/v3-usdc.baseSepolia.json` was written at deployment time, before this whitelisting, so its `marketState`
shows USDC as not yet allowed and its `pendingUsdcWhitelist` section holds the calldata that was scheduled. No USDC-paid job
has been settled on this market yet; the end-to-end dispute smoke test in `deployments/v3-trois-limites.baseSepolia.smoke.json`
was run on the SUPER-only market.

Bytecode check of the USDC market: the runtime bytecode compiled from this repository (solc 0.8.24, settings below)
matches `eth_getCode` of `0x51B8…be79` on `https://sepolia.base.org` byte for byte once the five immutable slots are masked,
including the CBOR metadata hash. Runtime size is 24,411 bytes (EIP-170 limit 24,576). Only the market contract was
compared for this release; the other contracts of the stack are listed in the deployment record.

The other addresses in `deployments/v3-usdc.baseSepolia.json` (the USDC stack):
staking `0x0D62…6f99`, timelock `0x2Ea0…bf1E`, draw engine `0x0ecE…7541`, mission terms `0xD13a…12DF`, testnet Safe
`0xFEAd…4Cb6` (shared with the earlier stack).

## Repository layout

| Path | Content |
|---|---|
| `contracts/v3/` | `SuperionJobMarketplaceV3` (main contract) |
| `contracts/v2/` | `SuperionStakingV2` (used by the V3 stack), `ISuperToken`; V2.1 marketplace/governor/timelock (only used by tests) |
| `contracts/vrf/` | `FrozenVrfDraw`: freezes the candidate list, makes one Chainlink VRF v2.5 request, draws the committee |
| `contracts/terms/` | `MissionTerms`: versioned parameters, each job bound to the version in force at creation |
| `contracts/governance/` | 48 h governance timelock with role restrictions; Safe guard |
| `contracts/deploy/` | Helper used to install the guard at Safe setup |
| `contracts/code/` | `CodeMissionSuites`: frozen test-suite commitments for code missions (does not run tests) |
| `contracts/test/` | Test-only contracts (local VRF coordinator mock without proof verification, fixtures, `MockUSDC` / `MockFeeToken` for the USDC tests) |
| `.chainlink-deps/` | 4 unmodified source files from `@chainlink/contracts` 1.5.0 (MIT), hashes in `vendor/CHAINLINK-PACKAGE-LOCK.json` |
| `certificates/` | `CertificateRegistry` v2: separate Hardhat project, tests, fictional example PDFs, deployment record |
| `test/`, `helpers/`, `reference/` | Test suite and local fixtures |
| `scripts/sepolia/` | Base Sepolia deployment, smoke-test and role-reading scripts (testnet only) |
| `deployments/` | Deployment and smoke-test records (`v3-usdc.baseSepolia.json` = USDC market) |
| `mechanism/` | Mechanism design note and dispute simulation (simulated data only) |

## Compiler

- solc **0.8.24**, `viaIR: true`, `evmVersion: cancun`
- Optimizer **runs = 1** for the market, FrozenVrfDraw, MissionTerms, timelock, guard and CodeMissionSuites
  (current sources: market runtime 23,820 bytes, under the EIP-170 limit of 24,576, margin 756, as recorded in `CHANGELOG.md`; the 21 December deployed market is 23,820 bytes, margin 756; the 20 December deployed market was 24,357 bytes, margin 219;
  the 7 December market was 24,031 bytes, margin 545; the 3 December F1+F2 market was 23,925 bytes; the earlier November USDC market was 24,411 bytes and the SUPER-only market was 23,543 bytes); runs = 200 for other files
- `SuperionToken.sol`: optimizer disabled, `evmVersion: paris`, no viaIR (original verified settings)
- `CertificateRegistry.sol`: runs = 200, viaIR, cancun (`certificates/hardhat.config.cjs`)

`hardhat.config.cjs` is local-only (no networks, keys or environment variables). `hardhat.sepolia.cjs` is the
testnet deployment config; it reads `PRIVATE_KEY` and `ETHERSCAN_API_KEY` from the environment only.

## Install and test

Requires Node.js 18+ (tested with Node 24) and Python 3 (to fetch pinned test dependencies with hash checks).

```bash
npm ci
npm run prepare-deps     # Safe 1.4.1 artifacts + Chainlink 1.5.0 sources from npm, SRI/SHA-256 verified
npx hardhat test         # expected: 513 passing, 0 failing (payment-token provider stake sources; count recorded in CHANGELOG.md)

cd certificates
npm ci
npx hardhat test         # expected: 30 passing
```

The V3 stack suite for the **current sources** is **513 passing, 0 failing**, the count [`CHANGELOG.md`](CHANGELOG.md) records for the payment-token provider stake change. The 20 December `onVerifierInactive` fix (commit `beed6258`) was **506 passing, 0 failing**.
The 14 December audit-fix sources (commit `a2c3113`) were **478 passing, 0 failing**.
The 7 December sources (commit `9dd5c20`) were **464 passing, 0 failing**.
The 3 December F1+F2 sources (commit `a622955`) were **459 passing, 0 failing**.
The CertificateRegistry is a separate Hardhat project; its 30 tests were last run on 11 November 2026 and the
`certificates/` project is unchanged. An earlier published snapshot (25 November 2026, USDC market sources) reported
351 V3-stack tests + 30 certificate tests = **381**; that figure is superseded by the 513-test suite above.
Some test files are labelled `RISK` / reproduction: they pass when they reproduce a documented, still-open design
question (see `CHANGELOG.md`), not because the risk is absent. The VRF used in tests is a local mock with **no**
cryptographic proof verification; only the Base Sepolia deployment uses the real Chainlink coordinator.

## Known limitations

- **Not audited.** Internal tests only.
- **Testnet-short windows** (challenge 180 s, commit/reveal 150 s, appeal 120 s, arbitration 1 h). Mainnet values are only a proposal.
- The Chainlink VRF v2.5 subscription used by the 7 December stack is owned by the testnet Safe. On 10 December 2026 the
  3 December draw engine was removed from it; that note records the subscription listing only the 7 December FrozenVrfDraw.
  The 14 December stack has its own FrozenVrfDraw (`0x6cC07e623B93Fa51bfD082eFB435fDC8A6903509`).
  The 20 December stack has its own FrozenVrfDraw (`0x52fF19c5f85b3d184B1DCE3eF8Ce1b6E60c06456`), which is a consumer of the subscription: the testnet Safe `addConsumer` (nonce 18) was executed on 20 December 2026 ([`0xe486df2b…`](https://sepolia.basescan.org/tx/0xe486df2b4666b5eb72653975febbaddcbd5970accc0f1f0f0b9984829ec4d69b), block 74341289).
  The 21 December stack has its own FrozenVrfDraw (`0xDD6A852301B03EC7B761C5da9Af5960B85C63307`), which is a consumer of the subscription: the testnet Safe `addConsumer` was executed on 21 December 2026 ([`0x2ed28d8d…`](https://sepolia.basescan.org/tx/0x2ed28d8d595113c7e25a0597f2aefb9ec0144538c066152935ff66ad4dd5a8ac), block 74467994) (see the current deployment section).
- The 48 h timelock delays and publishes governance changes; it does not prevent a bad proposal from being executed.
- The committee draw skips at most 40 busy verifiers; if almost all verifiers are busy, the dispute goes to Safe arbitration.
- The earlier November USDC market had a small EIP-170 margin (165 bytes at 24,411 bytes). [`CHANGELOG.md`](CHANGELOG.md)
  records 23,820 bytes for the current sources (commit `4c5cb5a4`, margin 756). The 20 December market was 24,357 bytes (margin 219). The 7 December market was 24,031 bytes (margin 545). The 3 December F1+F2 market was 23,925 bytes (margin 651).

## License

MIT — see [LICENSE](LICENSE). Files under `.chainlink-deps/` keep their upstream MIT license.
