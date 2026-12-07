// DEPLOIEMENT "V3 main 9dd5c20 (F1+F2 + F-02 PR#2 + exitVerifier PR#3)" 2026-12-07. Copie du script du 3 dec ; seule difference : REUTILISE l'abonnement VRF existant (proprietaire = Safe de TEST), le Safe ajoute le consommateur ensuite. Script d'origine : (audit C1 + H3 + H6 + M1 renounceRole + M7 + H2, freeze 1er dec). Base sur le script "PILE COMPLETE V3 2026-11-29" (frais 26 nov + verificateur absent + staking corrige file d'attente) : BASE SEPOLIA (84532) UNIQUEMENT.
// Copie de deploy-v3-fees-sepolia.cjs (meme procedure). Ajouts : setQueueRecipient(Timelock) avant la renonciation, rejeu attaque staking.
// Jamais mainnet. Le Safe mainnet n'est jamais touche.
// Nouveaux contrats seulement : nouveau StakingV3, nouveau SuperionFeeDistributor, nouveau Timelock 48h, nouveau marche.
// Les deploiements testnet existants (dont celui que le site utilise) ne sont pas modifies.
// DRY_RUN=1 : fork local de Base Sepolia (hardhat.fork-dryrun.cjs), deployeur impersonne, rien n'est diffuse, aucune cle utilisee.
// La cle du deployeur n'est lue que par Hardhat via la variable d'environnement PRIVATE_KEY ; ce script ne l'affiche jamais.
const fs = require("fs"), path = require("path");
const hre = require("hardhat"), { ethers, network } = hre;
const { MARKETPLACE_V3_PARAMS_FULL_TESTNET_2026_11_29: P } = require("../v3/config.cjs");

const DRY = process.env.DRY_RUN === "1";
const REAL_MAINNET_SAFE = "0xB633ae886bbb0939E0cB7130be0D367CED9f87D4";
const TESTNET_SAFE = "0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6";
const DEPLOYER_ADDR = "0xE60322A5543C2bAD26115053B586d9679F4A939f";
const SUPER = "0xf5a6F83CE27692A247C3B2d1b7e0a3C3234300b4";
const CIRCLE_USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const VRF = { coordinator: "0x5C210eF41CD1a72de73bF76eC39637bB0d3d7BEE", keyHash: "0x9e1344a1247c8a1785d0a4681a27152bffdb43666ae5bf7d14d24a5efd44bf71", confirmations: 3, callbackGasLimit: 2500000, nativePayment: true };
const EXISTING_SUB = "55276630812469173447966174712859720565982661279887671969696340416538469381342";
const DELAY = 48n * 3600n;
const COORD_ABI = [
  "function createSubscription() returns (uint256)", "function fundSubscriptionWithNative(uint256) payable",
  "function addConsumer(uint256,address)", "function requestSubscriptionOwnerTransfer(uint256,address)",
  "function getSubscription(uint256) view returns (uint96 balance,uint96 nativeBalance,uint64 reqCount,address subOwner,address[] consumers)",
  "event SubscriptionCreated(uint256 indexed subId, address owner)",
];
const OUTFILE = path.join(__dirname, "../../deployments", DRY ? "v3-main-9dd5c20-2026-12-07.baseSepolia.DRYRUN.json" : "v3-main-9dd5c20-2026-12-07.baseSepolia.json");

async function main() {
  if (DRY) await network.provider.send("hardhat_mine", ["0x1"]); // fork: execute on a local block
  const { chainId } = await ethers.provider.getNetwork();
  if (chainId !== 84532n) throw new Error("REFUS : chainId 84532 (Base Sepolia) uniquement");
  if (!DRY && network.name !== "baseSepolia") throw new Error("REFUS : reseau baseSepolia uniquement");
  if (DRY && network.name !== "hardhat") throw new Error("REFUS : DRY_RUN seulement sur le fork local");
  if (TESTNET_SAFE.toLowerCase() === REAL_MAINNET_SAFE.toLowerCase()) throw new Error("REFUS : Safe mainnet");
  if (!DRY && fs.existsSync(OUTFILE)) throw new Error("REFUS : " + OUTFILE + " existe deja (pas de second deploiement)");
  if (P.feeBps !== 1000 || P.treasuryShareBps !== 5000 || P.verifierShareBps !== 2500 || P.burnShareBps !== 500 || P.providerStakeBps !== 2000 || P.responseWindow !== 600 || P.voteCommitWindow !== 1200 || P.noRevealPenaltyBps !== 1000) throw new Error("parametres inattendus");

  let dep;
  if (DRY) {
    await network.provider.request({ method: "hardhat_impersonateAccount", params: [DEPLOYER_ADDR] });
    dep = await ethers.getSigner(DEPLOYER_ADDR);
    // fork only: hardhat fork gas pricing inflates the upfront check; real Base Sepolia gas is ~0.0001 ETH for the whole deploy
    await network.provider.send("hardhat_setBalance", [DEPLOYER_ADDR, "0x1BC16D674EC80000"]);
  } else {
    [dep] = await ethers.getSigners();
  }
  if (dep.address !== DEPLOYER_ADDR) throw new Error("Deployeur inattendu: " + dep.address);
  for (const a of [SUPER, CIRCLE_USDC, VRF.coordinator]) if ((await ethers.provider.getCode(a)) === "0x") throw new Error("contrat absent: " + a);

  const out = { version: "3.7-main-9dd5c20-2026-12-07", sourceCommit: "9dd5c200f9b10d492006299c5cd1629df19403bf", dryRun: DRY, network: "baseSepolia", chainId: 84532, deployedAt: new Date().toISOString(), deployer: dep.address, superToken: SUPER, usdcToken: CIRCLE_USDC,
    contracts: { testnetSafe: TESTNET_SAFE }, txs: {}, blocks: {}, constructorArgs: {}, vrf: { ...VRF }, params: Object.fromEntries(Object.entries(P).map(([k, v]) => [k, v.toString()])) };
  const bal0 = await ethers.provider.getBalance(dep.address);
  out.deployerEthBefore = ethers.formatEther(bal0);
  const save = () => fs.writeFileSync(OUTFILE, JSON.stringify(out, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  const log = (...a) => console.log(...a);
  const rec = async (key, txp) => { const r = await (await txp).wait(); if (r.status !== 1) throw new Error(key + " failed"); out.txs[key] = r.hash; out.blocks[key] = r.blockNumber; save(); log(key, r.hash, "block", r.blockNumber); return r; };
  const deploy = async (key, name, args) => {
    const c = await (await ethers.getContractFactory(name, dep)).deploy(...args);
    const r = await c.deploymentTransaction().wait();
    if (r.status !== 1) throw new Error("deploy_" + key + " failed");
    out.contracts[key] = await c.getAddress(); out.txs["deploy_" + key] = r.hash; out.blocks["deploy_" + key] = r.blockNumber; out.constructorArgs[key] = args; save();
    log(name, "@", out.contracts[key], r.hash, "block", r.blockNumber, "gas", r.gasUsed.toString());
    return c;
  };

  // 1. Abonnement Chainlink VRF 2.5 EXISTANT (cree le 3 dec, proprietaire = Safe de TEST depuis le 3 dec) : reutilise, rien n'est diffuse ici.
  const coord = new ethers.Contract(VRF.coordinator, COORD_ABI, dep);
  const subId = BigInt(EXISTING_SUB);
  const sub0 = await coord.getSubscription(subId);
  if (sub0.subOwner.toLowerCase() !== TESTNET_SAFE.toLowerCase()) throw new Error("abonnement VRF : proprietaire inattendu " + sub0.subOwner);
  out.vrf.subscriptionId = subId.toString(); out.vrf.reusedSubscription = true;
  // 2. Staking, puis FeeDistributor (n), Timelock (n+1), Marche (n+2) : adresses predites et verifiees
  const staking = await deploy("stakingV3", "SuperionStakingV2", [SUPER, dep.address, 60]);
  // ABSENT-VERIFIER-2026-11-29 (copie locale, NON executee) : module de sieges (delegatecall) deploye avant la prediction.
  const seats = await deploy("seatModule", "SuperionMarketV3Seats", []);
  const n = await ethers.provider.getTransactionCount(dep.address, "pending");
  const predictedMarket = ethers.getCreateAddress({ from: dep.address, nonce: n + 2 });
  const fd = await deploy("feeDistributor", "SuperionFeeDistributor", [predictedMarket, SUPER, await staking.getAddress()]);
  const timelock = await deploy("governanceTimelock", "SuperionGovernanceTimelock", [DELAY, [TESTNET_SAFE], [TESTNET_SAFE], ethers.ZeroAddress, predictedMarket]);
  const TL = await timelock.getAddress();
  const vrfCfg = { coordinator: VRF.coordinator, subscriptionId: subId, keyHash: VRF.keyHash, confirmations: VRF.confirmations, callbackGasLimit: VRF.callbackGasLimit, nativePayment: VRF.nativePayment };
  const market = await deploy("marketplaceV3", "SuperionJobMarketplaceV3", [SUPER, await staking.getAddress(), TL, TESTNET_SAFE, TESTNET_SAFE, TL, P, vrfCfg, await fd.getAddress(), await seats.getAddress()]);
  const M = await market.getAddress();
  if (M !== predictedMarket || (await fd.market()) !== M || (await market.feeDistributor()) !== (await fd.getAddress()) || (await timelock.officialMarket()) !== M) throw new Error("adresses incoherentes : arret");
  out.contracts.drawEngine = await market.drawEngine();
  out.contracts.missionTerms = await market.terms();

  // 3. Cablage VRF + roles, le deployeur renonce a tout
  // addConsumer : fait ensuite par le Safe de TEST (fichier Safe 1), seul proprietaire de l'abonnement.
  const OP = await staking.OPERATOR_ROLE(), ADMIN = ethers.ZeroHash;
  await rec("staking_setQueueRecipient_timelock", staking.setQueueRecipient(TL)); // QUEUE-FIX : file a staking nul -> tresorerie (Timelock)
  await rec("staking_grant_OPERATOR_market", staking.grantRole(OP, M));
  await rec("staking_grant_ADMIN_timelock", staking.grantRole(ADMIN, TL));
  await rec("staking_renounce_ADMIN_deployer", staking.renounceRole(ADMIN, dep.address));

  // 4. Relecture on-chain
  const terms = await ethers.getContractAt("MissionTerms", out.contracts.missionTerms);
  const cur = await terms.current();
  out.readBack = {
    feeBps: cur.feeBps.toString(), treasuryShareBps: cur.treasuryShareBps.toString(), verifierShareBps: cur.verifierShareBps.toString(), burnShareBps: cur.burnShareBps.toString(),
    providerStakeBps: cur.providerStakeBps.toString(),
    fd_market: await fd.market(), fd_superToken: await fd.superToken(), fd_staking: await fd.staking(), fd_epochLength: (await fd.epochLength()).toString(), fd_claimWindow: (await fd.claimWindow()).toString(), fd_inactivityEpochs: (await fd.inactivityEpochs()).toString(),
    fd_router: await fd.router(), fd_keeper: await fd.keeper(),
    market_treasury: await market.treasury(), market_fallbackTreasury: await market.fallbackTreasury(), market_feeDistributor: await market.feeDistributor(),
    timelock_minDelay: (await timelock.getMinDelay()).toString(), timelock_safe: await timelock.safe(),
  };
  for (const [k, v] of Object.entries({ feeBps: "1000", treasuryShareBps: "5000", verifierShareBps: "2500", burnShareBps: "500", providerStakeBps: "2000" })) if (out.readBack[k] !== v) throw new Error("relecture " + k);
  const roles = [];
  const MP = await market.PAUSER_ROLE(), MA = await market.ARBITER_ROLE();
  for (const [lab, a] of [["deployer", dep.address], ["testnetSafe", TESTNET_SAFE], ["timelock", TL]]) {
    for (const [cn, c, rn, role] of [["market", market, "DEFAULT_ADMIN", ADMIN], ["market", market, "PAUSER", MP], ["market", market, "ARBITER", MA], ["staking", staking, "DEFAULT_ADMIN", ADMIN], ["staking", staking, "OPERATOR", OP], ["timelock", timelock, "DEFAULT_ADMIN", ADMIN]])
      roles.push({ contract: cn, role: rn, account: a, label: lab, has: await c.hasRole(role, a) });
  }
  out.roles = roles;
  if (roles.some((r) => r.label === "deployer" && r.has)) throw new Error("le deployeur detient encore un role");
  const sub = await coord.getSubscription(subId);
  out.vrf.subscriptionState = { nativeBalance: ethers.formatEther(sub.nativeBalance), owner: sub.subOwner, consumers: sub.consumers, newEngineIsConsumer: sub.consumers.map((x) => x.toLowerCase()).includes(out.contracts.drawEngine.toLowerCase()) };
  out.deployerEthAfter = ethers.formatEther(await ethers.provider.getBalance(dep.address));
  save();
  out.readBack.staking_queueRecipient = await staking.queueRecipient();
  if (out.readBack.staking_queueRecipient !== TL) throw new Error("queueRecipient inattendu");
  out.readBack.market_responseWindowParam = cur.responseWindow.toString(); out.readBack.market_voteCommitWindowParam = cur.voteCommitWindow.toString();
  out.readBack.market_seatModule = await market.seatModule().catch(() => "n/a");
  save();
  // Rejeu de l'attaque KupiaSec sur la vraie pile (personne n'est stake) : le deployeur joue l'attaquant.
  if (process.env.REPLAY === "1") {
    const token = new ethers.Contract(SUPER, ["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)"], dep);
    const RW = ethers.parseEther("1"); const SA = await staking.getAddress(); out.replay = {};
    if ((await staking.totalSupply()) !== 0n) throw new Error("supply non nulle");
    await rec("replay_approve", token.approve(SA, RW + 10n));
    const tl0 = await token.balanceOf(TL), d0 = await token.balanceOf(dep.address);
    await rec("replay_1_depositRewards_zeroSupply", staking.depositRewards(RW));
    out.replay.timelockReceived = ((await token.balanceOf(TL)) - tl0).toString(); out.replay.queuedAfter = (await staking.queuedRewards()).toString();
    await rec("replay_2_stake_1wei", staking.stake(1n));
    await rec("replay_3_depositRewards_1wei", staking.depositRewards(1n));
    const el = await staking.rewardEligibleAt(dep.address);
    if (DRY) { await network.provider.send("evm_increaseTime", [70]); await network.provider.send("evm_mine", []); }
    else { for (;;) { const b = await ethers.provider.getBlock("latest"); if (BigInt(b.timestamp) > el + 2n) break; await new Promise((z) => setTimeout(z, 5000)); } }
    const b4 = await token.balanceOf(dep.address);
    await rec("replay_4_claimRewards", staking.claimRewards());
    out.replay.attackerClaimedWei = ((await token.balanceOf(dep.address)) - b4).toString();
    await rec("replay_5_requestUnstake_1wei", staking.requestUnstake(1n));
    out.replay.attackerNetWei = ((await token.balanceOf(dep.address)) - d0 + RW + 1n).toString();
    out.replay.totalSupplyEnd = (await staking.totalSupply()).toString();
    save(); log("REPLAY", JSON.stringify(out.replay));
    if (out.replay.timelockReceived !== RW.toString() || out.replay.attackerNetWei !== "0") throw new Error("rejeu inattendu");
  }
  if (process.env.SMOKE === "1") await require("./smoke-v3-fees.cjs")(out, dep, DRY, save);
  log("OK. Ecrit", OUTFILE);
  log(JSON.stringify(out.contracts, null, 1));
}
main().catch((e) => { console.error(e.message || e); process.exit(1); });
