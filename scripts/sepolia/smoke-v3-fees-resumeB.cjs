// REPRISE du test de fumee, mission B (contestation) sur Base Sepolia. AUCUN nouveau deploiement.
// 1) recharge l'abonnement VRF de CE deploiement (0,003 ETH ne couvre pas le cout max de la voie 30 gwei x 2,5 M gaz),
// 2) attend le tirage Chainlink VRF reel, 3) jury, votes, decision, cloture, controles.
const fs = require("fs"), path = require("path");
const { ethers, network } = require("hardhat");
const S = (n) => ethers.parseEther(String(n));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function main() {
  const { chainId } = await ethers.provider.getNetwork();
  if (network.name !== "baseSepolia" || chainId !== 84532n) throw new Error("REFUS : Base Sepolia uniquement");
  const F = path.join(__dirname, "../../deployments/v3-fees.baseSepolia.json");
  const out = JSON.parse(fs.readFileSync(F)); const C = out.contracts; const st = out.smoke;
  const save = () => fs.writeFileSync(F, JSON.stringify(out, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2));
  const [dep] = await ethers.getSigners(); if (dep.address !== out.deployer) throw new Error("deployeur inattendu");
  const log = (...a) => console.log(...a);
  const rec = async (key, txp) => { const r = await (await txp).wait(); if (r.status !== 1) throw new Error(key); st.txs[key] = { hash: r.hash, block: r.blockNumber }; save(); log(" ", key, r.hash, "block", r.blockNumber); return r; };
  const check = (label, ok, detail) => { st.checks.push({ label, ok, detail }); save(); log(ok ? "  OK " : "  ECHEC ", label, detail || ""); if (!ok) throw new Error("controle echoue: " + label); };
  const waitUntil = async (ts) => { while (BigInt((await ethers.provider.getBlock("latest")).timestamp) <= ts) await sleep(8000); };
  const keys = JSON.parse(fs.readFileSync(path.join(__dirname, "../../deployments/.smoke-wallets-fees.baseSepolia.json")));
  const W = Object.fromEntries(Object.entries(keys).map(([n, k]) => [n, new ethers.Wallet(k, ethers.provider)]));
  const token = await ethers.getContractAt("contracts/v2/ISuperToken.sol:ISuperToken", out.superToken, dep);
  const market = await ethers.getContractAt("SuperionJobMarketplaceV3", C.marketplaceV3, dep);
  const fd = await ethers.getContractAt("SuperionFeeDistributor", C.feeDistributor, dep);
  const engine = await ethers.getContractAt("FrozenVrfDraw", C.drawEngine, dep);
  const coord = new ethers.Contract(out.vrf.coordinator, ["function fundSubscriptionWithNative(uint256) payable", "function getSubscription(uint256) view returns (uint96 balance,uint96 nativeBalance,uint64 reqCount,address subOwner,address[] consumers)"], dep);
  const idB = BigInt(st.jobB); const subId = BigInt(out.vrf.subscriptionId);
  let s = await engine.status(idB, 0);
  if (s.state === 1n) {
    const sub = await coord.getSubscription(subId);
    if (sub.nativeBalance < S("0.1")) await rec("vrf_topUp_native", coord.fundSubscriptionWithNative(subId, { value: S("0.1") - sub.nativeBalance }));
    const t0 = Date.now(); for (;;) { s = await engine.status(idB, 0); if (s.state !== 1n) break; if (Date.now() - t0 > 40 * 60 * 1000) throw new Error("pas de reponse VRF apres 40 min"); await sleep(10000); }
    st.vrfWaitAfterTopUpSeconds = Math.round((Date.now() - t0) / 1000); save();
  }
  check("B: tirage VRF reel recu", s.state === 2n, "state " + s.state);
  if ((await market.committeeOf(idB)).length === 0) await rec("B_drawCommittee", market.drawCommittee(idB));
  const committee = Array.from(await market.committeeOf(idB)); st.committeeB = committee; save();
  const byAddr = Object.fromEntries(Object.values(W).map((w) => [w.address, w]));
  check("B: jury de 3 parmi les verificateurs de test", committee.length === 3 && committee.every((a) => byAddr[a]));
  const commitOf = (a) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bool", "bytes32", "address", "uint256"], [true, ethers.id("salt-" + a), a, idB]));
  for (const a of committee) if (!st.txs["B_commit_" + a.slice(0, 8)]) await rec("B_commit_" + a.slice(0, 8), market.connect(byAddr[a]).commitVote(idB, commitOf(a)));
  const rd = await market.rounds(idB, 0); await waitUntil(rd.commitDeadline);
  for (const a of committee) if (!st.txs["B_reveal_" + a.slice(0, 8)]) await rec("B_reveal_" + a.slice(0, 8), market.connect(byAddr[a]).revealVote(idB, true, ethers.id("salt-" + a)));
  if (!st.txs.B_resolveDispute) await rec("B_resolveDispute", market.resolveDispute(idB));
  const dd = await market.disputes(idB); await waitUntil(dd.appealDeadline + 5n);
  const tl0 = await token.balanceOf(C.governanceTimelock), sup0 = await token.totalSupply();
  const rB = await rec("B_finalizeDispute", market.finalizeDispute(idB));
  const eB = rB.logs.filter((l) => l.address === C.feeDistributor).map((l) => { try { return fd.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "FeeDistributed");
  check("B: prestataire gagnant, frais 10 SUPER = 5 / 2,5 / 2 / 0,5", eB && eB.args.fee === S(10) && eB.args.toTreasury === S(5) && eB.args.toVerifiers === S("2.5") && eB.args.toStakers === S(2) && eB.args.toBurn === S("0.5"));
  check("B: tresorerie +5 SUPER", (await token.balanceOf(C.governanceTimelock)) - tl0 === S(5));
  check("B: offre SUPER baisse d'au moins 0,5 (part brulee des frais)", sup0 - (await token.totalSupply()) >= S("0.5"), ethers.formatEther(sup0 - (await token.totalSupply())));
  st.jobBStatus = (await market.jobs(idB)).status.toString();
  check("B: module = dettes", (await token.balanceOf(C.feeDistributor)) === (await fd.liabilities(out.superToken)), ethers.formatEther(await fd.liabilities(out.superToken)));
  st.deployerEthAfterSmoke = ethers.formatEther(await ethers.provider.getBalance(dep.address)); st.finishedAt = new Date().toISOString(); save();
  log("FIN mission B, statut", st.jobBStatus);
}
main().catch((e) => { console.error(e.message || e); process.exit(1); });
