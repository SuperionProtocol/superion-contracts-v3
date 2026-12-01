# PROGRESS (fees 2026-11-26), updated 26 Nov 2026 (Europe/Zurich)

## Done
- Code: contracts/fees/SuperionFeeDistributor.sol (new), SuperionJobMarketplaceV3.sol + MissionTerms.sol modified (market runtime 24546 B < 24576).
- Last code change: exitVerifier calls feeDistributor.onVerifierInactive AFTER state changes (CEI).
- Full suite: 382 passing, 0 failing (351 existing incl. 6 adapted + 31 new). Log: test-results-full.log
- Slither (fresh JSON slither-new.json): High 1 = uninitialized-state _committees, pre-existing in original V3, FALSE POSITIVE
  (written through storage ref line 503; the testnet smoke seated a 3-juror jury). Medium 35 / Low 48 / Info 17, triaged (no real issue).
- Diff: changements-vs-v3-original.diff (git diff e83039a, new files included via git add -N in THIS copy only).
- Fork dry-run (DRY_RUN=1 SMOKE=1, hardhat.fork-dryrun.cjs, impersonated deployer, nothing broadcast): all checks OK (A SUPER, B dispute, C USDC).
  deployments/v3-fees.baseSepolia.DRYRUN.json

## Base Sepolia deploy: DONE ONCE (do NOT rerun deploy; script refuses if deployments/v3-fees.baseSepolia.json exists)
- Command: SMOKE=1 npx hardhat --config hardhat.sepolia-fees.cjs --network baseSepolia run scripts/sepolia/deploy-v3-fees-sepolia.cjs
- Log: deploy-sepolia.log ; record: deployments/v3-fees.baseSepolia.json
- Contracts: staking 0x81184cF6728Dc30a49806bb0910cd3570B739842, feeDistributor 0x769d47C5428DDC50B3B06FD51715A8080D204168,
  timelock 0x0b853CA97C741688e589344a95156711075c633E, market 0x5008803935b71E78F1b1dE154F4D5c85009995Ff
- Smoke A (SUPER no dispute) OK on-chain. Smoke B (dispute): challenge sent block 63666621, waiting real Chainlink VRF.
- USDC mission not possible on real testnet without Safe 2/3 + 48 h timelock (whitelist); covered on fork only.

## Remaining
- Finish/observe smoke B; if the process died, resume B manually (no redeploy).
- French PDF report rapport-changements.pdf; final summary.

## Update (VRF)
- VRF request was stuck: subscription funded 0.003 ETH, below the max-cost of the 30 gwei lane x 2.5 M gas. Hung process killed (no tx pending, nonce latest=pending=312).
- scripts/sepolia/smoke-v3-fees-resumeB.cjs: top-up to 0.1 ETH (tx 0x4b891e32...59f3, block 63669479), real VRF then arrived, jury of 3 drawn (block 63669531), commits sent. Log: smoke-resumeB.log
- Smoke B finished OK: reveal blocks 63670305-63670310, resolveDispute 63670311, finalizeDispute 63670957 (tx 0x002447f1...779f), job status 5, fee split 5/2.5/2/0.5 checked.
- Deployer nonce 316 (latest = pending). ETH 0.2560 -> 0.1489 (0.1 of it sits in the new VRF subscription).
- NEXT: French report rapport-changements.md/.html/.pdf.
- DONE: rapport-changements.md/.html/.pdf (5 pages). All tasks complete.

## Update (USDC whitelist on the NEW V3-fees deployment, 26 Nov 2026, Europe/Zurich)

- Goal: start the USDC whitelist (`setPaymentToken`) on market `0x5008803935b71E78F1b1dE154F4D5c85009995Ff` via testnet Safe `0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6` + Timelock `0x0b853CA97C741688e589344a95156711075c633E` (48 h). TESTNET ONLY. Mainnet Safe not touched.
- On-chain read (block 63848041, 26 Nov 2026 12:11 Zurich): USDC `0x036CbD53842c5426634e7929541eC2318f3dCF7e` is NOT allowed (allowed=false, maxBudget=0, superPerUnit=0). Only the Timelock holds market DEFAULT_ADMIN_ROLE. Deployer has no admin / proposer / executor role. Timelock minDelay=172800. Safe 1.4.1+L2, nonce=3, threshold=2, guard `0x8B0Be82fB1F3b7405524AB3be6a8955ea78FED12` (blocks DELEGATECALL, so no MultiSend batch). Owners are the same three addresses as the mainnet Safe; their keys were NOT used.
- Companion `setMinSuperPerUnit` was NOT included: no buyback router on this deployment; a USDC mission still completes (0.5% stays in burnReserve). Proven on the fork.
- VRF subscription `3790719…8309` is still owned by the deployer, with a pending transfer to the test Safe (requested in tx `0x9f3e6f69…f6cb`, block 63665564). Accept works as a direct Safe CALL (not through the Timelock). Prepared as a SEPARATE Safe tx.
- Fork simulation (hardhat.fork-usdc-sim.cjs, publicnode, impersonated Safe, nothing broadcast): all checks OK, including guard CALL vs DELEGATECALL, deployer cannot schedule, early execute reverts, after +48h USDC allowed (maxBudget 3000000000, superPerUnit 1e12), then a 100 USDC mission with fee split 5 / 2.5 / 2 / 0.5 and verifier claims. VRF accept on the fork set the owner to the test Safe. Evidence: deployments/safe-usdc-whitelist/fork-simulation-result.json. operationId `0x76e116a6fc0f7688d7fcee1bdc4056f4d3c446796e8fbb34ccc8038e7fcac736`.
- Live chain after the fork (block 63849774, 12:17 Zurich): still not scheduled (`isOperation` false), USDC still not allowed, Safe nonce still 3. No testnet tx was sent.
- Safe Transaction Builder files (import one at a time):
  - deployments/safe-usdc-whitelist/safe_batch_schedule_usdc_v3fees.json
  - deployments/safe-usdc-whitelist/safe_batch_vrf_accept_v3fees.json
  - deployments/safe-usdc-whitelist/safe_batch_execute_usdc_v3fees.json (ONLY after 48 h)
  - French guide: deployments/safe-usdc-whitelist/GUIDE-SAFE-USDC-V3FEES-FR.md
  - Status (read-only): `node scripts/sepolia/check-usdc-whitelist-status.cjs`
- Blocking: Mensur's 2-of-3 signatures are still required. The box holds the deployer key (also a mainnet Safe owner) but it was not used to sign or propose, because those owners are not testnet-only. Earliest execute time will be known only after the live `schedule` is executed (that timestamp + 172800 s, Zurich).

## Update (Safe queue proposals, 26 Nov 2026 12:29 Europe/Zurich)

- Proposed (NOT executed) to the Base Sepolia Safe Transaction Service, signed only by deployer 0xE603…939f:
  - nonce 3 schedule USDC whitelist, safeTxHash 0x030b86c152f59d5a9761a0d5649e6225735ae6194ea159e2bdd91f7cbe18c8a6, 1/2, isExecuted=false, to Timelock 0x0b853…633E, target market 0x500880…95Ff, delay 172800. Trusted.
  - nonce 4 VRF acceptSubscriptionOwnerTransfer, safeTxHash 0x59291ddf49b4011520f8f99b1426a588340f37373e5556136f2e104b366fe0a9, 1/2, isExecuted=false, to 0x5C210…7BEE. Trusted.
- EIP-712 domain used chainId 84532 and the testnet Safe only (checked against 8453 and the mainnet Safe). On-chain Safe nonce still 3.
- Queue: https://app.safe.global/transactions/queue?safe=basesep:0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6
- Mensur signature guide PDF: /workspace/superion-docs/usdc-v3fees-2026-11-26/guide-signature-safe.pdf
- Evidence: deployments/safe-usdc-whitelist/propose-result.json

## Update (FULL V3 stack 2026-11-29, Base Sepolia, Europe/Zurich)
- Suite 413/0 before deploy (test-results-full-stack-2026-11-29.log). Fork dry-run: replay + smoke A + B OK (C USDC fork-only stopped on a fork wallet ETH artifact).
- Deployed 17:49-17:50 Zurich, blocks 65245587-65245629: deployments/v3-full-2026-11-29.baseSepolia.json, log logs/deploy-v3-full-2026-11-29-sepolia.log.
  staking 0x95f6CA2f60c3558C92168DCaA81214261BF628B5 (queueRecipient = Timelock), seats 0xF39D0E24C5954237970D46b75351b9E9e90d8db8,
  feeDistributor 0x94698cCB03AD73a07d2ea679DBAaaDC6F9360A04, timelock 0xacbE507Ea868Cbf94Fb17972b0a158071622EF03, market 0x9dD24bAB0F4fEED9159e5746f1abE3F40b0B6485,
  drawEngine 0x599eAF5f0199e69C04B2376905303a185DbDd68D, missionTerms 0x46DDc234fEB14D656A617Ea9262433f03A4327d8. Testnet params responseWindow 600 / voteCommitWindow 1200.
- All 7 verified on Basescan (deployments/verify-args-full-2026-11-29/result.json). Replay attack: net 0. Smoke A + B (real VRF) OK, finalized 18:17 Zurich.
- Safe files (NOT signed): deployments/safe-v3-full-2026-11-29/ (1 VRF accept, 2 schedule USDC, 3 execute after 48h). Fork simulation OK.
- Site: live app.html hardcodes the trois-limites V3 addresses; not changed.
