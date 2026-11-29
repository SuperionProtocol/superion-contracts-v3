// TESTNET ONLY (Base Sepolia 84532). Signs with the deployer owner and proposes to the
// Safe Transaction Service. NEVER executes, never touches the mainnet Safe, never uses
// chainId 8453 in the EIP-712 domain. Never prints keys.
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
const P = require("./usdc-whitelist-params.cjs");

const RPC = process.env.RPC || "https://base-sepolia-rpc.publicnode.com";
const TX_SERVICE = "https://api.safe.global/tx-service/basesep";
const EXECUTOR = P.DEPLOYER;
const MAINNET_CHAIN = 8453;
const OUT = path.join(__dirname, "../../deployments/safe-usdc-whitelist/propose-result.json");

const SAFE_ABI = [
  "function nonce() view returns (uint256)",
  "function getThreshold() view returns (uint256)",
  "function getOwners() view returns (address[])",
  "function getTransactionHash(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 _nonce) view returns (bytes32)",
];

const EIP712_TYPES = {
  SafeTx: [
    { name: "to", type: "address" },
    { name: "value", type: "uint256" },
    { name: "data", type: "bytes" },
    { name: "operation", type: "uint8" },
    { name: "safeTxGas", type: "uint256" },
    { name: "baseGas", type: "uint256" },
    { name: "gasPrice", type: "uint256" },
    { name: "gasToken", type: "address" },
    { name: "refundReceiver", type: "address" },
    { name: "nonce", type: "uint256" },
  ],
};

function abort(msg) { throw new Error("ABORT: " + msg); }
function redact(s) { return String(s).replace(/0x[a-fA-F0-9]{64}\b/g, "0x[redacted]"); }

function loadDeployerKey() {
  const raw = fs.readFileSync("/workspace/superion-deploy/.env", "utf8");
  const env = Object.fromEntries(raw.split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => {
    const i = l.indexOf("=");
    return [l.slice(0, i), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
  }));
  if (!env.PRIVATE_KEY) abort("PRIVATE_KEY absente");
  return env.PRIVATE_KEY;
}

function typedHash(chainId, verifyingContract, message) {
  return ethers.TypedDataEncoder.hash({ chainId, verifyingContract }, EIP712_TYPES, message);
}

function packEthSign(sigHex) {
  const s = ethers.Signature.from(sigHex);
  const v = s.v + 4; // Safe ETH_SIGN
  if (v !== 31 && v !== 32) abort("v ETH_SIGN inattendu: " + v);
  return ethers.concat([s.r, s.s, ethers.toBeHex(v, 1)]);
}

function recoverEthSign(safeTxHash, packed) {
  const r = packed.slice(0, 66);
  const s = "0x" + packed.slice(66, 130);
  const vSafe = parseInt(packed.slice(130, 132), 16);
  const v = vSafe - 4;
  return ethers.verifyMessage(ethers.getBytes(safeTxHash), ethers.Signature.from({ r, s, v }));
}

async function postTx(body) {
  const url = `${TX_SERVICE}/api/v1/safes/${P.SAFE}/multisig-transactions/`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text: text.slice(0, 2000) };
}

async function getByNonce(nonce) {
  const url = `${TX_SERVICE}/api/v1/safes/${P.SAFE}/multisig-transactions/?nonce=${nonce}&executed=false`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) abort("lecture API nonce " + nonce + " HTTP " + res.status);
  return res.json();
}

async function getByHash(hash) {
  const url = `${TX_SERVICE}/api/v1/multisig-transactions/${hash}/`;
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  const text = await res.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: res.status, json, text: text.slice(0, 2000) };
}

function summarize(tx) {
  const confs = tx.confirmations || [];
  return {
    nonce: tx.nonce,
    safe: tx.safe,
    to: tx.to,
    value: tx.value,
    operation: tx.operation,
    safeTxHash: tx.safeTxHash,
    isExecuted: tx.isExecuted,
    confirmationsRequired: tx.confirmationsRequired,
    confirmationsCount: confs.length,
    confirmationOwners: confs.map((c) => c.owner),
    signatureTypes: confs.map((c) => c.signatureType),
    proposer: tx.proposer,
    trusted: tx.trusted,
    submissionDate: tx.submissionDate,
    dataPreview: (tx.data || "").slice(0, 10),
    dataDecodedMethod: (tx.dataDecoded && tx.dataDecoded.method) || null,
  };
}

async function main() {
  P.assertTestnetOnly();
  if (P.CHAIN_ID !== 84532) abort("CHAIN_ID interne != 84532");
  if (P.SAFE.toLowerCase() === P.MAINNET_SAFE.toLowerCase()) abort("Safe de test = Safe mainnet");

  const provider = new ethers.JsonRpcProvider(RPC, P.CHAIN_ID);
  const net = await provider.getNetwork();
  if (net.chainId !== BigInt(P.CHAIN_ID)) abort("RPC chainId=" + net.chainId);
  if (Number(net.chainId) === MAINNET_CHAIN) abort("RPC est le mainnet");

  const key = loadDeployerKey();
  const wallet = new ethers.Wallet(key, provider);
  if (wallet.address !== EXECUTOR) abort("la cle n'est pas le deployeur attendu: " + wallet.address);

  const safe = new ethers.Contract(P.SAFE, SAFE_ABI, provider);
  const nonce = await safe.nonce();
  const owners = await safe.getOwners();
  const threshold = await safe.getThreshold();
  if (nonce !== 3n) abort("nonce Safe inattendu: " + nonce + " (attendu 3)");
  if (threshold !== 2n) abort("seuil inattendu: " + threshold);
  if (!owners.map((a) => a.toLowerCase()).includes(EXECUTOR.toLowerCase())) abort("deployeur pas owner");
  if (owners.map((a) => a.toLowerCase()).includes(P.MAINNET_SAFE.toLowerCase())) abort("le Safe mainnet figure parmi les owners (inattendu, stop)");

  const p = P.build();
  const scheduleFile = JSON.parse(fs.readFileSync(path.join(__dirname, "../../deployments/safe-usdc-whitelist/safe_batch_schedule_usdc_v3fees.json"), "utf8"));
  const vrfFile = JSON.parse(fs.readFileSync(path.join(__dirname, "../../deployments/safe-usdc-whitelist/safe_batch_vrf_accept_v3fees.json"), "utf8"));
  if (scheduleFile.chainId !== "84532" || vrfFile.chainId !== "84532") abort("JSON chainId != 84532");
  if (scheduleFile.meta.createdFromSafeAddress.toLowerCase() !== P.SAFE.toLowerCase()) abort("JSON Safe");
  if (vrfFile.meta.createdFromSafeAddress.toLowerCase() !== P.SAFE.toLowerCase()) abort("JSON Safe VRF");
  const ev = scheduleFile.transactions[0].contractInputsValues;
  const rebuiltSchedule = P.TL_IFACE.encodeFunctionData("schedule", [
    ev.target, ev.value, ev.data, ev.predecessor, ev.salt, ev.delay,
  ]);
  if (rebuiltSchedule.toLowerCase() !== p.scheduleCalldata.toLowerCase()) abort("calldata schedule != fichier JSON / params");
  if (scheduleFile.transactions[0].to.toLowerCase() !== P.TIMELOCK.toLowerCase()) abort("to schedule");
  if (ev.target.toLowerCase() !== P.MARKET.toLowerCase()) abort("target != marche V3-fees");
  if (vrfFile.transactions[0].to.toLowerCase() !== P.VRF.toLowerCase()) abort("to VRF");
  if ((vrfFile.transactions[0].data || "").toLowerCase() !== p.vrfAcceptCalldata.toLowerCase()) abort("calldata VRF != fichier");

  const common = {
    value: 0n,
    operation: 0,
    safeTxGas: 0n,
    baseGas: 0n,
    gasPrice: 0n,
    gasToken: ethers.ZeroAddress,
    refundReceiver: ethers.ZeroAddress,
  };

  const jobs = [
    { label: "nonce3-schedule-usdc", nonce: 3n, to: P.TIMELOCK, data: rebuiltSchedule, expectedMethod: "schedule" },
    { label: "nonce4-vrf-accept", nonce: 4n, to: P.VRF, data: p.vrfAcceptCalldata, expectedMethod: "acceptSubscriptionOwnerTransfer" },
  ];

  const built = [];
  for (const job of jobs) {
    const message = {
      to: job.to,
      value: common.value,
      data: job.data,
      operation: common.operation,
      safeTxGas: common.safeTxGas,
      baseGas: common.baseGas,
      gasPrice: common.gasPrice,
      gasToken: common.gasToken,
      refundReceiver: common.refundReceiver,
      nonce: job.nonce,
    };
    const onchain = await safe.getTransactionHash(
      message.to, message.value, message.data, message.operation,
      message.safeTxGas, message.baseGas, message.gasPrice, message.gasToken, message.refundReceiver, message.nonce
    );
    const offline84532 = typedHash(84532, P.SAFE, message);
    const offline8453 = typedHash(MAINNET_CHAIN, P.SAFE, message);
    const offlineMainnetSafe = typedHash(84532, P.MAINNET_SAFE, message);
    if (onchain.toLowerCase() !== offline84532.toLowerCase()) {
      abort(`${job.label}: hash on-chain != EIP-712 chainId 84532 (${onchain} vs ${offline84532})`);
    }
    if (onchain.toLowerCase() === offline8453.toLowerCase()) abort(job.label + ": le hash coincide avec le domaine mainnet 8453");
    if (onchain.toLowerCase() === offlineMainnetSafe.toLowerCase()) abort(job.label + ": le hash coincide avec le Safe mainnet");
    built.push({ ...job, message, safeTxHash: onchain });
  }

  const results = [];
  for (const job of built) {
    const raw = await wallet.signMessage(ethers.getBytes(job.safeTxHash));
    const packed = packEthSign(raw);
    const recovered = recoverEthSign(job.safeTxHash, packed);
    if (recovered.toLowerCase() !== EXECUTOR.toLowerCase()) abort(job.label + ": signature recuperée incorrecte " + recovered);

    const body = {
      to: job.to,
      value: "0",
      data: job.data,
      operation: 0,
      safeTxGas: 0,
      baseGas: 0,
      gasPrice: 0,
      gasToken: ethers.ZeroAddress,
      refundReceiver: ethers.ZeroAddress,
      nonce: Number(job.nonce),
      contractTransactionHash: job.safeTxHash,
      sender: EXECUTOR,
      signature: packed,
      origin: "Superion V3-fees Base Sepolia (testnet only): " + job.label,
    };
    const posted = await postTx(body);
    if (posted.status !== 201 && posted.status !== 200) {
      abort(job.label + " POST HTTP " + posted.status + " " + redact(posted.text));
    }

    // Verify via API
    let fetched = await getByHash(job.safeTxHash);
    if (fetched.status !== 200 || !fetched.json) {
      // brief retry in case of indexing lag
      await new Promise((r) => setTimeout(r, 2000));
      fetched = await getByHash(job.safeTxHash);
    }
    if (fetched.status !== 200 || !fetched.json) abort(job.label + " introuvable apres propose, HTTP " + fetched.status + " " + redact(fetched.text || ""));
    const tx = fetched.json;
    const sum = summarize(tx);
    const ok =
      tx.safe.toLowerCase() === P.SAFE.toLowerCase() &&
      tx.safeTxHash.toLowerCase() === job.safeTxHash.toLowerCase() &&
      Number(tx.nonce) === Number(job.nonce) &&
      tx.to.toLowerCase() === job.to.toLowerCase() &&
      (tx.data || "").toLowerCase() === job.data.toLowerCase() &&
      Number(tx.operation) === 0 &&
      tx.isExecuted === false &&
      Number(tx.confirmationsRequired) === 2 &&
      (tx.confirmations || []).length === 1 &&
      (tx.confirmations || [])[0].owner.toLowerCase() === EXECUTOR.toLowerCase() &&
      Number(net.chainId) === 84532;
    if (!ok) abort(job.label + " verification API echouee: " + JSON.stringify(sum));
    results.push({ label: job.label, safeTxHash: job.safeTxHash, postStatus: posted.status, verification: sum, ok: true });
    console.log(JSON.stringify({ proposed: job.label, safeTxHash: job.safeTxHash, confirmations: "1/2", isExecuted: false, method: sum.dataDecodedMethod }, null, 2));
  }

  const out = {
    ok: results.every((r) => r.ok),
    executed: false,
    chainId: Number(net.chainId),
    testnetSafe: P.SAFE,
    mainnetSafeUntouched: P.MAINNET_SAFE,
    proposer: EXECUTOR,
    safeNonceBefore: nonce.toString(),
    queueLink: "https://app.safe.global/transactions/queue?safe=basesep:0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6",
    results,
    proposedAt: new Date().toISOString(),
  };
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify({ ok: out.ok, executed: false, chainId: out.chainId, file: OUT, hashes: results.map((r) => ({ label: r.label, safeTxHash: r.safeTxHash, confirmations: "1/2" })) }, null, 2));
}

main().catch((e) => {
  console.error(redact(e && e.message ? e.message : e));
  process.exit(1);
});
