// TEST DE FUMEE "FRAIS 2026-11-26". Appele par deploy-v3-fees-sepolia.cjs quand SMOKE=1.
// Base Sepolia reelle : missions SUPER (sans et avec contestation, tirage Chainlink VRF reel). La mission USDC demande
// la liste blanche USDC via le Timelock 48 h du Safe testnet 2/3 : elle n'est jouee que sur le fork local (DRY_RUN=1).
// Portefeuilles de test jetables ; cles stockees en local (fichier 0600), jamais affichees.
const fs = require("fs"), path = require("path");
const { ethers, network } = require("hardhat");
const S = (n) => ethers.parseEther(String(n));
const U = (n) => ethers.parseUnits(String(n), 6);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = async function smoke(out, dep, DRY, save) {
  const C = out.contracts; const st = (out.smoke = out.smoke || { txs: {}, checks: [] });
  const log = (...a) => console.log(...a);
  const rec = async (key, txp) => { const r = await (await txp).wait(); if (r.status !== 1) throw new Error(key); st.txs[key] = { hash: r.hash, block: r.blockNumber }; save(); log(" ", key, r.hash, "block", r.blockNumber); return r; };
  const check = (label, ok, detail) => { st.checks.push({ label, ok, detail }); save(); log(ok ? "  OK " : "  ECHEC ", label, detail || ""); if (!ok) throw new Error("controle echoue: " + label); };
  const waitUntil = async (ts) => {
    if (DRY) { const now = BigInt((await ethers.provider.getBlock("latest")).timestamp); if (now <= ts) { await network.provider.send("evm_setNextBlockTimestamp", [Number(ts) + 1]); await network.provider.send("evm_mine"); } return; }
    while (BigInt((await ethers.provider.getBlock("latest")).timestamp) <= ts) await sleep(8000);
  };
  const WAL = path.join(__dirname, "../../deployments", DRY ? ".smoke-wallets-fees.DRYRUN.json" : ".smoke-wallets-fees.baseSepolia.json");
  let keys; if (fs.existsSync(WAL)) keys = JSON.parse(fs.readFileSync(WAL)); else { keys = {}; for (const n of ["provider", "challenger", "v1", "v2", "v3"]) keys[n] = ethers.Wallet.createRandom().privateKey; fs.writeFileSync(WAL, JSON.stringify(keys), { mode: 0o600 }); }
  const W = Object.fromEntries(Object.entries(keys).map(([n, k]) => [n, new ethers.Wallet(k, ethers.provider)]));
  st.wallets = Object.fromEntries(Object.entries(W).map(([n, w]) => [n, w.address]));
  const token = await ethers.getContractAt("contracts/v2/ISuperToken.sol:ISuperToken", out.superToken, dep);
  const staking = await ethers.getContractAt("SuperionStakingV2", C.stakingV3, dep);
  const market = await ethers.getContractAt("SuperionJobMarketplaceV3", C.marketplaceV3, dep);
  const fd = await ethers.getContractAt("SuperionFeeDistributor", C.feeDistributor, dep);
  const engine = await ethers.getContractAt("FrozenVrfDraw", C.drawEngine, dep);
  const TL = C.governanceTimelock;
  const feeEvent = (r) => r.logs.filter((l) => l.address === C.feeDistributor).map((l) => { try { return fd.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "FeeDistributed");
  const jobIdOf = (r) => r.logs.map((l) => { try { return market.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "JobCreated").args.jobId;

  // 1. financement et inscription
  const ethNeed = { provider: "0.001", challenger: "0.003", v1: "0.001", v2: "0.001", v3: "0.001" }; // le depot de contestation lance la requete VRF (gaz eleve)
  for (const [n, w] of Object.entries(W)) { const have = await ethers.provider.getBalance(w.address); if (have < S(ethNeed[n])) await rec("fund_eth_" + n, dep.sendTransaction({ to: w.address, value: S(ethNeed[n]) - have })); }
  const amt = { provider: 300, challenger: 200, v1: 1200, v2: 1200, v3: 1200 };
  for (const [n, w] of Object.entries(W)) if ((await token.balanceOf(w.address)) < S(amt[n])) await rec("fund_super_" + n, token.transfer(w.address, S(amt[n])));
  for (const n of ["v1", "v2", "v3"]) { const w = W[n];
    await rec("approve_staking_" + n, token.connect(w).approve(C.stakingV3, S(1000)));
    await rec("stake_" + n, staking.connect(w).stake(S(1000)));
    await rec("registerVerifier_" + n, market.connect(w).registerVerifier());
    await rec("checkIn_" + n, fd.connect(w).checkIn()); }
  await rec("approve_staking_provider", token.connect(W.provider).approve(C.stakingV3, S(200)));
  await rec("stake_provider", staking.connect(W.provider).stake(S(200)));

  // 2. mission A : 100 SUPER, sans contestation
  await rec("approve_market_A", token.approve(C.marketplaceV3, S(100)));
  const idA = jobIdOf(await rec("A_createJob", market.createJob(S(100), 3600, "ipfs://superion-fees-smoke-A (mission de TEST fictive)")));
  st.jobA = idA.toString();
  await rec("A_assignJob", market.connect(W.provider).assignJob(idA));
  await rec("A_submitResult", market.connect(W.provider).submitResult(idA, "ipfs://superion-fees-smoke-A-result"));
  const stProvBal0 = await token.balanceOf(W.provider.address), tlBal0 = await token.balanceOf(TL), sup0 = await token.totalSupply(), stkBal0 = await token.balanceOf(C.stakingV3);
  await waitUntil(await market.effectiveProtectedDeadline(idA));
  const rA = await rec("A_finalizeJob", market.finalizeJob(idA));
  const eA = feeEvent(rA);
  check("A: frais 10 SUPER = 5 entreprise + 2,5 verificateurs + 2 stakers + 0,5 brules", eA && eA.args.fee === S(10) && eA.args.toTreasury === S(5) && eA.args.toVerifiers === S("2.5") && eA.args.toStakers === S(2) && eA.args.toBurn === S("0.5"), eA && [eA.args.fee, eA.args.toTreasury, eA.args.toVerifiers, eA.args.toStakers, eA.args.toBurn].map((x) => ethers.formatEther(x)).join(" / "));
  check("A: prestataire recoit 90 SUPER", (await token.balanceOf(W.provider.address)) - stProvBal0 === S(90));
  check("A: tresorerie (Timelock) recoit 5 SUPER", (await token.balanceOf(TL)) - tlBal0 === S(5));
  check("A: offre totale SUPER -0,5", sup0 - (await token.totalSupply()) === S("0.5"));
  check("A: staking recoit 2 SUPER", (await token.balanceOf(C.stakingV3)) - stkBal0 === S(2));
  check("A: module = dettes (2,5 SUPER reserve verificateurs)", (await token.balanceOf(C.feeDistributor)) === (await fd.liabilities(out.superToken)) && (await fd.liabilities(out.superToken)) === S("2.5"));

  // 3. mission B : 100 SUPER, contestee, jury de 3, le prestataire gagne
  await rec("approve_market_B", token.approve(C.marketplaceV3, S(100)));
  const idB = jobIdOf(await rec("B_createJob", market.createJob(S(100), 3600, "ipfs://superion-fees-smoke-B (mission de TEST fictive)")));
  st.jobB = idB.toString();
  await rec("B_assignJob", market.connect(W.provider).assignJob(idB));
  await rec("B_submitResult", market.connect(W.provider).submitResult(idB, "ipfs://superion-fees-smoke-B-result"));
  const [bond] = await market.disputeAmounts(S(100)); st.bondB = ethers.formatEther(bond);
  await rec("B_approve_bond", token.connect(W.challenger).approve(C.marketplaceV3, bond));
  await rec("B_challengeJob", market.connect(W.challenger).challengeJob(idB, ethers.id("fees-smoke-seed")));
  let s = await engine.status(idB, 0);
  check("B: requete VRF en attente", s.state === 1n, "requestId " + s.requestId);
  if (DRY) {
    const coordAddr = await engine.coordinator();
    await network.provider.request({ method: "hardhat_impersonateAccount", params: [coordAddr] });
    await network.provider.send("hardhat_setBalance", [coordAddr, "0xDE0B6B3A7640000"]);
    const co = await ethers.getSigner(coordAddr);
    await rec("B_fork_fulfill_simulated", engine.connect(co).rawFulfillRandomWords(s.requestId, [BigInt(ethers.id("fork-word"))]));
  } else {
    const t0 = Date.now(); for (;;) { s = await engine.status(idB, 0); if (s.state !== 1n) break; if (Date.now() - t0 > 50 * 60 * 1000) throw new Error("pas de reponse VRF apres 50 min"); await sleep(10000); }
    st.vrfWaitSeconds = Math.round((Date.now() - t0) / 1000);
  }
  await rec("B_drawCommittee", market.drawCommittee(idB));
  const committee = Array.from(await market.committeeOf(idB)); st.committeeB = committee;
  const byAddr = Object.fromEntries(Object.values(W).map((w) => [w.address, w]));
  check("B: jury de 3 parmi les verificateurs de test", committee.length === 3 && committee.every((a) => byAddr[a]));
  const commitOf = (a) => ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["bool", "bytes32", "address", "uint256"], [true, ethers.id("salt-" + a), a, idB]));
  for (const a of committee) await rec("B_commit_" + a.slice(0, 8), market.connect(byAddr[a]).commitVote(idB, commitOf(a)));
  const rd = await market.rounds(idB, 0); await waitUntil(rd.commitDeadline);
  for (const a of committee) await rec("B_reveal_" + a.slice(0, 8), market.connect(byAddr[a]).revealVote(idB, true, ethers.id("salt-" + a)));
  await rec("B_resolveDispute", market.resolveDispute(idB));
  const dd = await market.disputes(idB); await waitUntil(dd.appealDeadline + 5n);
  const rB = await rec("B_finalizeDispute", market.finalizeDispute(idB));
  const eB = feeEvent(rB);
  check("B: prestataire gagnant, frais 10 % repartis", eB && eB.args.fee === S(10) && eB.args.toTreasury === S(5) && eB.args.toVerifiers === S("2.5"), eB && ethers.formatEther(eB.args.fee));
  st.jobBStatus = (await market.jobs(idB)).status.toString();
  check("B: module = dettes", (await token.balanceOf(C.feeDistributor)) === (await fd.liabilities(out.superToken)));

  // 4. mission C (fork seulement) : 100 USDC, liste blanche via Timelock simulee, parts payees en USDC
  if (DRY) {
    const USDC = out.usdcToken;
    const erc = new ethers.Contract(USDC, ["function balanceOf(address) view returns(uint256)", "function approve(address,uint256) returns(bool)"], dep);
    await network.provider.request({ method: "hardhat_impersonateAccount", params: [TL] });
    await network.provider.send("hardhat_setBalance", [TL, "0xDE0B6B3A7640000"]);
    await rec("C_fork_timelock_setPaymentToken", market.connect(await ethers.getSigner(TL)).setPaymentToken(USDC, true, U(3000), 10n ** 12n));
    const slot = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address", "uint256"], [dep.address, 9]));
    await network.provider.send("hardhat_setStorageAt", [USDC, slot, ethers.toBeHex(U(1000), 32)]);
    check("C: USDC de test credites sur le fork", (await erc.balanceOf(dep.address)) === U(1000));
    await rec("C_approve", erc.approve(C.marketplaceV3, U(100)));
    const idC = jobIdOf(await rec("C_createJobWithToken", market.createJobWithToken(USDC, U(100), 3600, "ipfs://superion-fees-smoke-C")));
    await rec("C_assignJob", market.connect(W.provider).assignJob(idC));
    await rec("C_submitResult", market.connect(W.provider).submitResult(idC, "ipfs://superion-fees-smoke-C-result"));
    const tl0 = await erc.balanceOf(TL);
    await waitUntil(await market.effectiveProtectedDeadline(idC));
    const eC = feeEvent(await rec("C_finalizeJob", market.finalizeJob(idC)));
    check("C: frais 10 USDC = 5 / 2,5 / 2 / 0,5 (reserve de rachat)", eC && eC.args.fee === U(10) && eC.args.toTreasury === U(5) && eC.args.toVerifiers === U("2.5") && eC.args.toStakers === U(2) && eC.args.toBurn === U("0.5"));
    check("C: tresorerie recoit 5 USDC", (await erc.balanceOf(TL)) - tl0 === U(5));
    check("C: reserve de rachat 0,5 USDC", (await fd.burnReserve(USDC)) === U("0.5"));
    const e = await fd.currentEpoch();
    await waitUntil(await fd.currentEnd()); await rec("C_poke", fd.poke());
    let paid = 0n;
    for (const n of ["v1", "v2", "v3"]) { const b0 = await erc.balanceOf(W[n].address); await rec("C_claim_verifier_" + n, fd.connect(W[n]).claim(0, USDC, e)); paid += (await erc.balanceOf(W[n].address)) - b0; }
    check("C: les 3 verificateurs actifs touchent 2,5 USDC (au plus, arrondi)", paid <= U("2.5") && U("2.5") - paid < 3n, ethers.formatUnits(paid, 6));
    check("C: module USDC = dettes", (await erc.balanceOf(C.feeDistributor)) === (await fd.liabilities(USDC)));
  }
  st.deployerEthAfterSmoke = ethers.formatEther(await ethers.provider.getBalance(dep.address));
  save();
};
