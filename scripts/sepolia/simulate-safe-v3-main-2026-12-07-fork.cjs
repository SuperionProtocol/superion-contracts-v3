// FORK SEULEMENT (rien diffuse, aucune cle) : rejoue les 3 fichiers Safe via le VRAI execTransaction du Safe de TEST,
// avec 2 vraies signatures de proprietaires (approveHash, signatures pre-validees v=1), donc guard et seuil 2/2 reels.
const fs = require("fs"), path = require("path"); const { ethers, network } = require("hardhat");
const SAFE = "0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6", MAIN = "0xB633ae886bbb0939E0cB7130be0D367CED9f87D4";
const O1 = "0xE60322A5543C2bAD26115053B586d9679F4A939f", O2 = "0xCbbe3094345D4aB47dD6e23bcD893927566B6938";
const SAFE_ABI = ["function nonce() view returns (uint256)", "function getThreshold() view returns (uint256)", "function getGuard() view returns (address)",
  "function getTransactionHash(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,uint256) view returns (bytes32)", "function approveHash(bytes32)",
  "function execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes) payable returns (bool)",
  "event ExecutionSuccess(bytes32 indexed txHash, uint256 payment)", "event ExecutionFailure(bytes32 indexed txHash, uint256 payment)"];
const dir = path.join(__dirname, "../../deployments/safe-v3-main-2026-12-07");
function txOf(file) {
  const j = JSON.parse(fs.readFileSync(path.join(dir, file))); if (j.chainId !== "84532" || j.meta.createdFromSafeAddress !== SAFE || j.transactions.length !== 1) throw new Error("fichier inattendu " + file);
  const t = j.transactions[0], m = t.contractMethod;
  const iface = new ethers.Interface([`function ${m.name}(${m.inputs.map((i) => i.type).join(",")})`]);
  return { to: t.to, value: BigInt(t.value), data: t.data || iface.encodeFunctionData(m.name, m.inputs.map((i) => t.contractInputsValues[i.name])) };
}
async function imp(a) { await network.provider.request({ method: "hardhat_impersonateAccount", params: [a] }); await network.provider.send("hardhat_setBalance", [a, "0xDE0B6B3A7640000"]); return ethers.getSigner(a); }
async function exec(label, tx, out) {
  const s = new ethers.Contract(SAFE, SAFE_ABI, ethers.provider); const n = await s.nonce();
  const h = await s.getTransactionHash(tx.to, tx.value, tx.data, 0, 0, 0, 0, ethers.ZeroAddress, ethers.ZeroAddress, n);
  const owners = [O1, O2].sort((a, b) => (BigInt(a) < BigInt(b) ? -1 : 1));
  for (const o of owners) { console.log(label, "approveHash", o); await (await s.connect(await imp(o)).approveHash(h)).wait(); }
  console.log(label, "exec");
  const sigs = "0x" + owners.map((o) => ethers.zeroPadValue(o, 32).slice(2) + ethers.ZeroHash.slice(2) + "01").join("");
  const r = await (await s.connect(await imp(O2)).execTransaction(tx.to, tx.value, tx.data, 0, 0, 0, 0, ethers.ZeroAddress, ethers.ZeroAddress, sigs, { gasLimit: 3_000_000 })).wait();
  const ev = r.logs.map((l) => { try { return s.interface.parseLog(l); } catch { return null; } }).filter(Boolean).map((e) => e.name);
  out[label] = { safeNonce: n.toString(), safeTxHash: h, status: r.status, events: ev, gasUsed: r.gasUsed.toString() };
  if (r.status !== 1 || !ev.includes("ExecutionSuccess")) throw new Error(label + " ECHEC");
}
(async () => {
  await network.provider.send("hardhat_mine", ["0x1"]);
  if ((await ethers.provider.getNetwork()).chainId !== 84532n || network.name !== "hardhat") throw new Error("fork seulement");
  if (SAFE.toLowerCase() === MAIN.toLowerCase()) throw new Error("refus");
  const R = JSON.parse(fs.readFileSync(path.join(dir, "calldata-record.json")));
  const s = new ethers.Contract(SAFE, SAFE_ABI, ethers.provider);
  const out = { forkBlock: await ethers.provider.getBlockNumber(), threshold: (await s.getThreshold()).toString(), guard: ethers.getAddress("0x" + (await ethers.provider.getStorage(SAFE, "0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8")).slice(26)), signers: [O1, O2], executor: O2 };
  const coord = new ethers.Contract(R.coordinator, ["function getSubscription(uint256) view returns (uint96,uint96,uint64,address,address[])"], ethers.provider);
  await exec("file1_addConsumer", txOf("1_safe_vrf_addconsumer_v3main.json"), out);
  out.vrfConsumersAfter = [...(await coord.getSubscription(R.subscriptionId))[4]];
  if (!out.vrfConsumersAfter.map((x) => x.toLowerCase()).includes(R.drawEngine.toLowerCase())) throw new Error("consommateur absent");
  await exec("file2_schedule", txOf("2_safe_schedule_usdc_v3main.json"), out);
  const tl = new ethers.Contract(R.timelock, ["function isOperationPending(bytes32) view returns (bool)", "function isOperationReady(bytes32) view returns (bool)", "function isOperationDone(bytes32) view returns (bool)"], ethers.provider);
  out.pendingAfterSchedule = await tl.isOperationPending(R.operationId); out.readyImmediately = await tl.isOperationReady(R.operationId);
  try { await exec("file3_execute_TOO_EARLY", txOf("3_safe_execute_usdc_v3main_APRES_48H.json"), out); out.earlyExecute = "PASSE (anormal)"; } catch (e) { out.earlyExecute = "refuse avant 48 h (normal)"; delete out.file3_execute_TOO_EARLY; }
  await network.provider.send("evm_increaseTime", [172801]); await network.provider.send("evm_mine", []);
  out.readyAfter48h = await tl.isOperationReady(R.operationId);
  await exec("file3_execute", txOf("3_safe_execute_usdc_v3main_APRES_48H.json"), out);
  out.operationDone = await tl.isOperationDone(R.operationId);
  const m = new ethers.Contract(R.market, ["function paymentTokens(address) view returns (bool,uint256,uint256)"], ethers.provider);
  out.usdcAfter = (await m.paymentTokens("0x036CbD53842c5426634e7929541eC2318f3dCF7e")).map(String);
  if (out.earlyExecute !== "refuse avant 48 h (normal)" || !out.operationDone || out.usdcAfter[0] !== "true") throw new Error("resultat inattendu " + JSON.stringify(out));
  out.allOk = true;
  fs.writeFileSync(path.join(dir, "fork-simulation-result.json"), JSON.stringify(out, null, 2) + "\n"); console.log(JSON.stringify(out, null, 1));
})().catch((e) => { console.error(e); process.exit(1); });
