// FORK ONLY of Base Sepolia. Impersonates the test Safe. Never broadcasts, never loads owner keys.
const fs = require("fs");
const path = require("path");
const { ethers, network } = require("hardhat");
const P = require("./usdc-whitelist-params.cjs");

const OUT_DIR = path.join(__dirname, "../../deployments/safe-usdc-whitelist");
const MAINNET_SAFE = P.MAINNET_SAFE;
const U = (n) => ethers.parseUnits(String(n), 6);
const S = (n) => ethers.parseEther(String(n));

const PROVIDER = "0x8138c33a50337f05FdB13BCDA07037B1dcFaB60f";
const V1 = "0xA8344155371d7761cA8a3dbA3155a603d759EEBf";
const V2 = "0x3E212B7A50c3e23B1a28A4842B8Acf9A297D02AB";
const V3 = "0x8F54fF4792Bd4A7AC3D98276A925bd156D2770CC";

function abort(msg) { throw new Error("ABORT: " + msg); }

async function impersonate(addr) {
  await network.provider.request({ method: "hardhat_impersonateAccount", params: [addr] });
  await network.provider.send("hardhat_setBalance", [addr, "0x56BC75E2D63100000"]); // 100 ETH test
  return ethers.getSigner(addr);
}

async function main() {
  P.assertTestnetOnly();
  // EDR refuses eth_call on the exact fork block without a complete hardfork history.
  // Mining one local block makes later calls run after the fork block (current hardfork).
  await network.provider.send("evm_mine");
  const net = await ethers.provider.getNetwork();
  if (net.chainId !== 84532n) abort("pas chainId 84532, got " + net.chainId);
  if (network.name !== "hardhat") abort("pas un reseau hardhat/fork: " + network.name);
  if (P.SAFE.toLowerCase() === MAINNET_SAFE.toLowerCase()) abort("Safe de test = Safe mainnet");

  const p = P.build();
  const market = await ethers.getContractAt("SuperionJobMarketplaceV3", P.MARKET);
  const tl = await ethers.getContractAt("SuperionGovernanceTimelock", P.TIMELOCK);
  const fd = await ethers.getContractAt("SuperionFeeDistributor", P.FD);
  const guard = new ethers.Contract(P.GUARD, P.GUARD_ABI, ethers.provider);
  const vrf = new ethers.Contract(P.VRF, P.VRF_IFACE.fragments, ethers.provider);
  const usdc = new ethers.Contract(P.USDC, [
    "function balanceOf(address) view returns (uint256)",
    "function approve(address,uint256) returns (bool)",
    "function decimals() view returns (uint8)",
    "function symbol() view returns (string)",
  ], ethers.provider);

  const checks = [];
  const check = (label, ok, detail) => {
    checks.push({ label, ok: !!ok, detail: detail == null ? undefined : String(detail) });
    console.log(ok ? "  OK " : "  ECHEC ", label, detail == null ? "" : detail);
    if (!ok) abort("controle echoue: " + label + (detail ? " " + detail : ""));
  };

  const startBlock = await ethers.provider.getBlock("latest");
  const before = await market.paymentTokens(P.USDC);
  check("USDC pas encore autorise", before.allowed === false && before.maxBudget === 0n && before.superPerUnit === 0n,
    JSON.stringify({ allowed: before.allowed, maxBudget: before.maxBudget.toString(), superPerUnit: before.superPerUnit.toString() }));
  check("admin marche = Timelock seulement",
    (await market.hasRole(ethers.ZeroHash, P.TIMELOCK)) === true &&
    (await market.hasRole(ethers.ZeroHash, P.SAFE)) === false &&
    (await market.hasRole(ethers.ZeroHash, P.DEPLOYER)) === false);
  check("minDelay 48 h", (await tl.getMinDelay()) === BigInt(P.DELAY), (await tl.getMinDelay()).toString());
  check("USDC 6 decimales", (await usdc.decimals()) === 6n || Number(await usdc.decimals()) === 6, await usdc.symbol());

  const opId = await tl.hashOperation(P.MARKET, 0n, p.setPaymentTokenCalldata, P.PREDECESSOR, P.SALT);
  const offline = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(
    ["address", "uint256", "bytes", "bytes32", "bytes32"],
    [P.MARKET, 0n, p.setPaymentTokenCalldata, P.PREDECESSOR, P.SALT]
  ));
  check("hashOperation on-chain = hash hors chaine", opId.toLowerCase() === offline.toLowerCase(), opId);
  check("operation absente avant schedule", (await tl.isOperation(opId)) === false);

  // Guard: CALL to timelock.schedule must pass; DELEGATECALL must fail.
  const emptySigs = "0x";
  try {
    await guard.checkTransaction.staticCall(
      P.TIMELOCK, 0n, p.scheduleCalldata, 0, 0, 0, 0, ethers.ZeroAddress, ethers.ZeroAddress, emptySigs, P.DEPLOYER,
      { from: P.SAFE }
    );
    check("garde accepte schedule en CALL (operation 0)", true);
  } catch (e) {
    check("garde accepte schedule en CALL (operation 0)", false, e.shortMessage || e.message);
  }
  try {
    await guard.checkTransaction.staticCall(
      P.TIMELOCK, 0n, p.scheduleCalldata, 1, 0, 0, 0, ethers.ZeroAddress, ethers.ZeroAddress, emptySigs, P.DEPLOYER,
      { from: P.SAFE }
    );
    check("garde refuse DELEGATECALL (operation 1)", false, "la garde a laisse passer le DELEGATECALL");
  } catch (e) {
    const msg = (e.shortMessage || e.message || "").toString();
    check("garde refuse DELEGATECALL (operation 1)", /DelegateCallBlocked/i.test(msg) || msg.includes("DelegateCall"), msg);
  }
  try {
    await guard.checkTransaction.staticCall(
      P.VRF, 0n, p.vrfAcceptCalldata, 0, 0, 0, 0, ethers.ZeroAddress, ethers.ZeroAddress, emptySigs, P.DEPLOYER,
      { from: P.SAFE }
    );
    check("garde accepte accept VRF en CALL", true);
  } catch (e) {
    check("garde accepte accept VRF en CALL", false, e.shortMessage || e.message);
  }

  // Deployer (not a proposer) cannot schedule.
  try {
    await tl.connect(await impersonate(P.DEPLOYER)).schedule.staticCall(
      P.MARKET, 0n, p.setPaymentTokenCalldata, P.PREDECESSOR, P.SALT, P.DELAY
    );
    check("le deployeur ne peut pas schedule", false, "staticCall a reussi");
  } catch (e) {
    check("le deployeur ne peut pas schedule", true, e.shortMessage || "revert");
  }

  const safeSigner = await impersonate(P.SAFE);

  // VRF accept first (direct call, no timelock) — proves the pending transfer is still valid.
  let vrfBefore, vrfAfter, vrfOk = false, vrfErr = null;
  try {
    vrfBefore = await vrf.getSubscription(P.SUB);
  } catch (e) {
    vrfBefore = { error: e.shortMessage || e.message };
  }
  try {
    const txV = await vrf.connect(safeSigner).acceptSubscriptionOwnerTransfer(P.SUB);
    const recV = await txV.wait();
    vrfAfter = await vrf.getSubscription(P.SUB);
    vrfOk = vrfAfter.subOwner.toLowerCase() === P.SAFE.toLowerCase();
    check("VRF acceptSubscriptionOwnerTransfer depuis le Safe (fork)", vrfOk, JSON.stringify({
      tx: recV.hash, status: recV.status, ownerAfter: vrfAfter.subOwner, nativeBalance: ethers.formatEther(vrfAfter.nativeBalance),
    }));
  } catch (e) {
    vrfErr = e.shortMessage || e.message;
    check("VRF acceptSubscriptionOwnerTransfer depuis le Safe (fork)", false, vrfErr);
  }

  // Schedule from the Safe (this is what execTransaction ultimately does).
  const schedTx = await tl.connect(safeSigner).schedule(
    P.MARKET, 0n, p.setPaymentTokenCalldata, P.PREDECESSOR, P.SALT, P.DELAY
  );
  const schedRec = await schedTx.wait();
  const ts = await tl.getTimestamp(opId);
  check("schedule reussi (CallScheduled)", schedRec.status === 1 && (await tl.isOperationPending(opId)) === true, JSON.stringify({
    hash: schedRec.hash, block: schedRec.blockNumber, eta: ts.toString(),
  }));
  check("pas encore pret ni fait", (await tl.isOperationReady(opId)) === false && (await tl.isOperationDone(opId)) === false);

  // Execute too early must revert.
  try {
    await tl.connect(safeSigner).execute.staticCall(P.MARKET, 0n, p.setPaymentTokenCalldata, P.PREDECESSOR, P.SALT);
    check("execute trop tot est refuse", false, "staticCall a reussi");
  } catch (e) {
    check("execute trop tot est refuse", true, e.shortMessage || "revert");
  }

  // Warp 48h + 1s and execute.
  const after = Number(ts) + 1;
  await network.provider.send("evm_setNextBlockTimestamp", [after]);
  await network.provider.send("evm_mine");
  check("operation prete apres 48 h", (await tl.isOperationReady(opId)) === true);

  const execTx = await tl.connect(safeSigner).execute(P.MARKET, 0n, p.setPaymentTokenCalldata, P.PREDECESSOR, P.SALT);
  const execRec = await execTx.wait();
  const afterTok = await market.paymentTokens(P.USDC);
  check("execute reussi et USDC autorise",
    execRec.status === 1 && afterTok.allowed === true && afterTok.maxBudget === P.MAX_BUDGET && afterTok.superPerUnit === P.SUPER_PER_UNIT,
    JSON.stringify({ hash: execRec.hash, block: execRec.blockNumber, allowed: afterTok.allowed, maxBudget: afterTok.maxBudget.toString(), superPerUnit: afterTok.superPerUnit.toString() })
  );
  check("maxJobBudgetForToken(USDC) = 3000 USDC ou borne par le plafond de stake",
    (await market.maxJobBudgetForToken(P.USDC)) > 0n,
    (await market.maxJobBudgetForToken(P.USDC)).toString()
  );

  // End-to-end small USDC mission (no dispute), same path as smoke C, via impersonation (no keys loaded).
  const creator = await impersonate(P.DEPLOYER);
  const provider = await impersonate(PROVIDER);
  const v1 = await impersonate(V1);
  const v2 = await impersonate(V2);
  const v3 = await impersonate(V3);
  const slot = ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(["address", "uint256"], [P.DEPLOYER, 9]));
  await network.provider.send("hardhat_setStorageAt", [P.USDC, slot, ethers.toBeHex(U(1000), 32)]);
  const erc = usdc.connect(creator);
  check("USDC de test credites sur le fork (slot 9)", (await erc.balanceOf(P.DEPLOYER)) === U(1000), (await erc.balanceOf(P.DEPLOYER)).toString());
  await (await erc.approve(P.MARKET, U(100))).wait();
  const createRec = await (await market.connect(creator).createJobWithToken(P.USDC, U(100), 3600, "ipfs://superion-v3fees-fork-usdc")).wait();
  const jobCreated = createRec.logs.map((l) => { try { return market.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "JobCreated");
  const jobId = jobCreated.args.jobId;
  await (await market.connect(provider).assignJob(jobId)).wait();
  await (await market.connect(provider).submitResult(jobId, "ipfs://superion-v3fees-fork-usdc-result")).wait();
  const deadline = await market.effectiveProtectedDeadline(jobId);
  await network.provider.send("evm_setNextBlockTimestamp", [Number(deadline) + 1]);
  await network.provider.send("evm_mine");
  const tl0 = await erc.balanceOf(P.TIMELOCK);
  const finRec = await (await market.finalizeJob(jobId)).wait();
  const feeEv = finRec.logs.filter((l) => l.address.toLowerCase() === P.FD.toLowerCase()).map((l) => { try { return fd.interface.parseLog(l); } catch { return null; } }).find((e) => e && e.name === "FeeDistributed");
  check("mission USDC 100 : frais 10 = 5 / 2,5 / 2 / 0,5",
    !!(feeEv && feeEv.args.fee === U(10) && feeEv.args.toTreasury === U(5) && feeEv.args.toVerifiers === U("2.5") && feeEv.args.toStakers === U(2) && feeEv.args.toBurn === U("0.5")),
    feeEv ? [feeEv.args.fee, feeEv.args.toTreasury, feeEv.args.toVerifiers, feeEv.args.toStakers, feeEv.args.toBurn].map((x) => ethers.formatUnits(x, 6)).join(" / ") : "pas d'evenement"
  );
  check("tresorerie (Timelock) recoit 5 USDC", (await erc.balanceOf(P.TIMELOCK)) - tl0 === U(5));
  check("reserve de rachat 0,5 USDC", (await fd.burnReserve(P.USDC)) === U("0.5"), (await fd.burnReserve(P.USDC)).toString());
  const epoch = await fd.currentEpoch();
  const end = await fd.currentEnd();
  await network.provider.send("evm_setNextBlockTimestamp", [Number(end) + 1]);
  await network.provider.send("evm_mine");
  await (await fd.poke()).wait();
  let paid = 0n;
  for (const s of [v1, v2, v3]) {
    const b0 = await erc.balanceOf(s.address);
    await (await fd.connect(s).claim(0, P.USDC, epoch)).wait();
    paid += (await erc.balanceOf(s.address)) - b0;
  }
  check("3 verificateurs actifs touchent 2,5 USDC (arrondi au plus)", paid <= U("2.5") && U("2.5") - paid < 3n, ethers.formatUnits(paid, 6));
  check("module USDC = dettes", (await erc.balanceOf(P.FD)) === (await fd.liabilities(P.USDC)));

  const result = {
    ok: checks.every((c) => c.ok),
    simulatedOnly: true,
    broadcast: false,
    forkFrom: {
      chainId: "84532",
      blockNumber: startBlock.number,
      timestamp: startBlock.timestamp,
      timeZurich: new Date(startBlock.timestamp * 1000).toLocaleString("fr-CH", { timeZone: "Europe/Zurich" }),
    },
    operationId: opId,
    salt: P.SALT,
    scheduleEtaUnix: ts.toString(),
    vrf: {
      ok: vrfOk,
      error: vrfErr,
      ownerBefore: vrfBefore && vrfBefore.subOwner,
      ownerAfter: vrfAfter && vrfAfter.subOwner,
    },
    usdcAfterExecute: {
      allowed: afterTok.allowed,
      maxBudget: afterTok.maxBudget.toString(),
      superPerUnit: afterTok.superPerUnit.toString(),
    },
    jobId: jobId.toString(),
    checks,
  };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  fs.writeFileSync(path.join(OUT_DIR, "fork-simulation-result.json"), JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify({ ok: result.ok, operationId: opId, eta: ts.toString(), vrfOk, jobId: jobId.toString(), failed: checks.filter((c) => !c.ok).map((c) => c.label) }, null, 2));
  if (!result.ok) process.exit(1);
}

main().catch((e) => {
  const msg = String(e && e.message ? e.message : e);
  console.error(msg.replace(/0x[a-fA-F0-9]{64}(?![a-fA-F0-9])/g, (h) => (h.length === 66 ? h : "[redacted]")));
  // Don't redact addresses or tx hashes of length 66 that are public; only bare 32-byte keys. Keep message.
  console.error(msg);
  process.exit(1);
});
