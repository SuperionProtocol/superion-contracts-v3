// DEPLOIEMENT "QUEUE-FIX 2026-11-29" : BASE SEPOLIA (84532) UNIQUEMENT. Jamais mainnet. Le Safe mainnet n'est jamais touche.
// Deploie seulement le staking corrige (SuperionStakingV2 V2.4), queueRecipient = Timelock V3 frais (tresorerie testnet).
// Le marche V3 et le FeeDistributor ont l'adresse du staking en "immutable" : aucun cablage possible vers eux.
// Puis rejoue l'attaque KupiaSec avec le deployeur (1 wei), et remet l'admin au Timelock (comme la procedure V3 frais).
// DRY_RUN=1 : fork local (hardhat.fork-dryrun.cjs), deployeur impersonne, rien diffuse. La cle n'est jamais affichee.
const fs = require("fs"), path = require("path");
const hre = require("hardhat"), { ethers, network } = hre;
const DRY = process.env.DRY_RUN === "1";
const REAL_MAINNET_SAFE = "0xB633ae886bbb0939E0cB7130be0D367CED9f87D4";
const TESTNET_SAFE = "0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6";
const DEPLOYER_ADDR = "0xE60322A5543C2bAD26115053B586d9679F4A939f";
const SUPER = "0xf5a6F83CE27692A247C3B2d1b7e0a3C3234300b4";
const TL = "0x0b853CA97C741688e589344a95156711075c633E"; // Timelock V3 frais = tresorerie du marche V3 frais
const MARKET_V3_FEES = "0x5008803935b71E78F1b1dE154F4D5c85009995Ff";
const REWARD = ethers.parseEther(process.env.REPLAY_REWARD || "1"); // "frais" deposes quand personne n'est stake
const OUTFILE = path.join(__dirname, "../../deployments", DRY ? "staking-queue-fix.baseSepolia.DRYRUN.json" : "staking-queue-fix.baseSepolia.json");
const ERC20 = ["function balanceOf(address) view returns (uint256)", "function approve(address,uint256) returns (bool)"];

async function main() {
  if (DRY) await network.provider.send("hardhat_mine", ["0x1"]); // fork: execute on a local block
  const { chainId } = await ethers.provider.getNetwork();
  if (chainId !== 84532n) throw new Error("REFUS : chainId 84532 uniquement");
  if (!DRY && network.name !== "baseSepolia") throw new Error("REFUS : reseau baseSepolia uniquement");
  if (DRY && network.name !== "hardhat") throw new Error("REFUS : DRY_RUN seulement sur le fork local");
  for (const a of [TESTNET_SAFE, TL, MARKET_V3_FEES]) if (a.toLowerCase() === REAL_MAINNET_SAFE.toLowerCase()) throw new Error("REFUS : Safe mainnet");
  if (!DRY && fs.existsSync(OUTFILE)) throw new Error("REFUS : " + OUTFILE + " existe deja");
  let dep;
  if (DRY) { await network.provider.request({ method: "hardhat_impersonateAccount", params: [DEPLOYER_ADDR] }); dep = await ethers.getSigner(DEPLOYER_ADDR); }
  else [dep] = await ethers.getSigners();
  if (dep.address !== DEPLOYER_ADDR) throw new Error("Deployeur inattendu");
  // le Timelock vise est bien la tresorerie du marche V3 frais
  const mk = new ethers.Contract(MARKET_V3_FEES, ["function treasury() view returns (address)", "function staking() view returns (address)"], ethers.provider);
  if ((await mk.treasury()) !== TL) throw new Error("tresorerie V3 frais inattendue");
  const token = new ethers.Contract(SUPER, ERC20, dep);
  if ((await token.balanceOf(dep.address)) < REWARD + 10n) throw new Error("pas assez de SUPER testnet pour le rejeu");

  const out = { version: "2.4-queue-fix-2026-11-29", dryRun: DRY, network: "baseSepolia", chainId: 84532, deployedAt: new Date().toISOString(), deployer: dep.address, superToken: SUPER,
    contracts: { testnetSafe: TESTNET_SAFE, queueRecipientTimelock: TL, marketV3FeesUnchanged: MARKET_V3_FEES, marketV3FeesStakingUnchanged: await mk.staking() }, txs: {}, blocks: {}, constructorArgs: {}, replay: {} };
  out.deployerEthBefore = ethers.formatEther(await ethers.provider.getBalance(dep.address));
  const save = () => fs.writeFileSync(OUTFILE, JSON.stringify(out, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  const rec = async (key, txp) => { const r = await (await txp).wait(); if (r.status !== 1) throw new Error(key + " failed"); out.txs[key] = r.hash; out.blocks[key] = r.blockNumber; save(); console.log(key, r.hash, "block", r.blockNumber); return r; };

  const args = [SUPER, dep.address, 60];
  const st = await (await ethers.getContractFactory("SuperionStakingV2", dep)).deploy(...args);
  const r0 = await st.deploymentTransaction().wait();
  const S = await st.getAddress();
  out.contracts.stakingQueueFix = S; out.txs.deploy_stakingQueueFix = r0.hash; out.blocks.deploy_stakingQueueFix = r0.blockNumber; out.constructorArgs.stakingQueueFix = args; save();
  console.log("SuperionStakingV2 (V2.4) @", S, r0.hash, "block", r0.blockNumber);
  await rec("setQueueRecipient_timelock", st.setQueueRecipient(TL));

  // Rejeu de l'attaque : frais arrivent sans staker, puis 1 wei stake + depot 1 wei + attente du delai + claim
  await rec("approve_super", token.approve(S, REWARD + 10n));
  const tl0 = await token.balanceOf(TL), d0 = await token.balanceOf(dep.address);
  if ((await st.totalSupply()) !== 0n) throw new Error("supply non nulle");
  await rec("replay_1_depositRewards_zeroSupply", st.depositRewards(REWARD));
  out.replay.queuedAfterZeroSupplyDeposit = (await st.queuedRewards()).toString();
  out.replay.timelockReceived = ((await token.balanceOf(TL)) - tl0).toString();
  await rec("replay_2_stake_1wei", st.stake(1n));
  await rec("replay_3_depositRewards_1wei", st.depositRewards(1n));
  const eligibleAt = await st.rewardEligibleAt(dep.address);
  if (DRY) { await network.provider.send("evm_increaseTime", [70]); await network.provider.send("evm_mine", []); }
  else { for (;;) { const b = await ethers.provider.getBlock("latest"); if (BigInt(b.timestamp) > eligibleAt + 2n) break; await new Promise((z) => setTimeout(z, 5000)); } }
  const b4 = await token.balanceOf(dep.address);
  await rec("replay_4_claimRewards", st.claimRewards());
  out.replay.attackerClaimedWei = ((await token.balanceOf(dep.address)) - b4).toString();
  await rec("replay_5_requestUnstake_1wei", st.requestUnstake(1n)); // supply revient a 0 ; 1 wei recuperable dans 7 jours
  out.replay.attackerNetWei = ((await token.balanceOf(dep.address)) - d0 + REWARD + 1n).toString(); // hors 1 wei en unbonding
  out.replay.note = "net = ce que le deployeur-attaquant recupere en plus de ce qu'il a lui-meme mis (le depot 'frais' de REWARD est compte a part)";
  out.replay.queuedEnd = (await st.queuedRewards()).toString(); out.replay.totalSupplyEnd = (await st.totalSupply()).toString();
  out.replay.timelockReceivedTotal = ((await token.balanceOf(TL)) - tl0).toString();
  if (out.replay.timelockReceived !== REWARD.toString() || out.replay.attackerClaimedWei !== "1") throw new Error("rejeu inattendu : " + JSON.stringify(out.replay));

  // Roles, comme la procedure V3 frais : admin -> Timelock, le deployeur renonce. Pas d'OPERATOR (aucun marche ne peut l'utiliser).
  const ADMIN = ethers.ZeroHash;
  await rec("staking_grant_ADMIN_timelock", st.grantRole(ADMIN, TL));
  await rec("staking_renounce_ADMIN_deployer", st.renounceRole(ADMIN, dep.address));
  out.readBack = { queueRecipient: await st.queueRecipient(), rewardEligibilityDelay: (await st.rewardEligibilityDelay()).toString(), superToken: await st.superToken(),
    adminTimelock: await st.hasRole(ADMIN, TL), adminDeployer: await st.hasRole(ADMIN, dep.address), operatorDeployer: await st.hasRole(await st.OPERATOR_ROLE(), dep.address),
    totalSupply: (await st.totalSupply()).toString(), queuedRewards: (await st.queuedRewards()).toString(), totalUnbonding: (await st.totalUnbonding()).toString(), superBalance: (await token.balanceOf(S)).toString(),
    block: await ethers.provider.getBlockNumber() };
  if (out.readBack.adminDeployer || out.readBack.operatorDeployer || !out.readBack.adminTimelock || out.readBack.queueRecipient !== TL) throw new Error("relecture roles inattendue");
  out.deployerEthAfter = ethers.formatEther(await ethers.provider.getBalance(dep.address));
  save(); console.log("OK", OUTFILE); console.log(JSON.stringify({ contracts: out.contracts, replay: out.replay, readBack: out.readBack }, null, 1));
}
main().catch((e) => { console.error(e.message || e); process.exit(1); });
