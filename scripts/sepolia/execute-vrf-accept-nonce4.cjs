// TESTNET ONLY (Base Sepolia 84532). Executes the already-signed Safe nonce 4
// (accept VRF subscription owner transfer). NEVER executes the Timelock,
// never touches the mainnet Safe, never uses chainId 8453. Never prints keys.
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
const P = require("./usdc-whitelist-params.cjs");

const RPC = process.env.RPC || "https://sepolia.base.org";
const TX_SERVICE = "https://api.safe.global/tx-service/basesep";
const EXPECTED_HASH = "0x59291ddf49b4011520f8f99b1426a588340f37373e5556136f2e104b366fe0a9";
const MENSUR = "0xCbbe3094345D4aB47dD6e23bcD893927566B6938";
const EXECUTOR = P.DEPLOYER;
const MAINNET_CHAIN = 8453;
const OUT = path.join(__dirname, "../../deployments/safe-usdc-whitelist/execute-nonce4-result.json");

const SAFE_ABI = [
  "function nonce() view returns (uint256)",
  "function getThreshold() view returns (uint256)",
  "function getOwners() view returns (address[])",
  "function getTransactionHash(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,uint256 _nonce) view returns (bytes32)",
  "function execTransaction(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address refundReceiver,bytes signatures) payable returns (bool)",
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
function redact(s) {
  return String(s)
    .replace(/PRIVATE_KEY[^\s]*/g, "PRIVATE_KEY=[redacted]")
    .replace(/0x[a-fA-F0-9]{64}\b/g, (m) => {
      const keep = new Set([
        EXPECTED_HASH.toLowerCase(),
        "0x030b86c152f59d5a9761a0d5649e6225735ae6194ea159e2bdd91f7cbe18c8a6",
        "0x76e116a6fc0f7688d7fcee1bdc4056f4d3c446796e8fbb34ccc8038e7fcac736",
      ]);
      return keep.has(m.toLowerCase()) ? m : "0x[redacted]";
    });
}
function zTime(unix) {
  return new Date(unix * 1000).toLocaleString("fr-CH", {
    timeZone: "Europe/Zurich",
    dateStyle: "full",
    timeStyle: "long",
  });
}

function loadDeployerKey() {
  const raw = fs.readFileSync("/workspace/superion-deploy/.env", "utf8");
  const env = Object.fromEntries(raw.split(/\r?\n/).filter((l) => /^[A-Z_]+=/.test(l)).map((l) => {
    const i = l.indexOf("=");
    return [l.slice(0, i), l.slice(i + 1).trim().replace(/^["']|["']$/g, "")];
  }));
  if (!env.PRIVATE_KEY) abort("PRIVATE_KEY absente");
  return env.PRIVATE_KEY;
}

function recoverOwner(safeTxHash, packed, message) {
  if (!packed || packed.length !== 132) abort("signature longueur inattendue");
  const r = packed.slice(0, 66);
  const s = "0x" + packed.slice(66, 130);
  const v = parseInt(packed.slice(130, 132), 16);
  if (v === 31 || v === 32) {
    const sig = ethers.Signature.from({ r, s, v: v - 4 });
    return { method: "ETH_SIGN", v, owner: ethers.verifyMessage(ethers.getBytes(safeTxHash), sig) };
  }
  if (v === 27 || v === 28) {
    const sig = ethers.Signature.from({ r, s, v });
    const owner = ethers.verifyTypedData(
      { chainId: 84532, verifyingContract: P.SAFE },
      EIP712_TYPES,
      message,
      sig
    );
    const raw = ethers.recoverAddress(safeTxHash, sig);
    if (owner.toLowerCase() !== raw.toLowerCase()) abort("EIP-712 recover mismatch");
    return { method: "EIP712", v, owner };
  }
  abort("type de signature inattendu v=" + v);
}

async function main() {
  P.assertTestnetOnly();
  if (P.CHAIN_ID !== 84532) abort("CHAIN_ID interne != 84532");
  if (P.SAFE.toLowerCase() === P.MAINNET_SAFE.toLowerCase()) abort("Safe de test = Safe mainnet");
  if (P.SAFE.toLowerCase() !== "0xfeadc7024f99c9ef9fe7580ed2543d57c26a4cb6") abort("Safe inattendu");

  const provider = new ethers.JsonRpcProvider(RPC, P.CHAIN_ID, { staticNetwork: true });
  const net = await provider.getNetwork();
  if (Number(net.chainId) !== 84532) abort("RPC chainId=" + net.chainId);
  if (Number(net.chainId) === MAINNET_CHAIN) abort("RPC est le mainnet");

  const key = loadDeployerKey();
  const wallet = new ethers.Wallet(key, provider);
  if (wallet.address !== EXECUTOR) abort("la cle n'est pas le deployeur attendu: " + wallet.address);

  const res = await fetch(`${TX_SERVICE}/api/v1/multisig-transactions/${EXPECTED_HASH}/`, {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) abort("lecture API HTTP " + res.status);
  const tx = await res.json();
  if (tx.safe.toLowerCase() !== P.SAFE.toLowerCase()) abort("API Safe incorrect");
  if (tx.safe.toLowerCase() === P.MAINNET_SAFE.toLowerCase()) abort("API a renvoye le Safe mainnet");
  if (tx.safeTxHash.toLowerCase() !== EXPECTED_HASH.toLowerCase()) abort("safeTxHash API incorrect");
  if (Number(tx.nonce) !== 4) abort("nonce API != 4: " + tx.nonce);
  if (Number(tx.operation) !== 0) abort("operation != 0");
  if (tx.to.toLowerCase() !== P.VRF.toLowerCase()) abort("to != coordinateur VRF");
  if (tx.isExecuted) abort("deja executee, stop");
  const p = P.build();
  if ((tx.data || "").toLowerCase() !== p.vrfAcceptCalldata.toLowerCase()) abort("calldata != accept VRF");

  const message = {
    to: tx.to,
    value: BigInt(tx.value),
    data: tx.data,
    operation: Number(tx.operation),
    safeTxGas: BigInt(tx.safeTxGas),
    baseGas: BigInt(tx.baseGas),
    gasPrice: BigInt(tx.gasPrice),
    gasToken: tx.gasToken,
    refundReceiver: tx.refundReceiver,
    nonce: BigInt(tx.nonce),
  };
  const offline = ethers.TypedDataEncoder.hash({ chainId: 84532, verifyingContract: P.SAFE }, EIP712_TYPES, message);
  if (offline.toLowerCase() !== EXPECTED_HASH.toLowerCase()) abort("hash EIP-712 hors ligne != attendu");

  const safe = new ethers.Contract(P.SAFE, SAFE_ABI, wallet);
  const onchainNonce = await safe.nonce();
  if (onchainNonce !== 4n) abort("nonce on-chain != 4: " + onchainNonce);
  const threshold = await safe.getThreshold();
  if (threshold !== 2n) abort("seuil != 2");
  const owners = (await safe.getOwners()).map((a) => a.toLowerCase());
  if (!owners.includes(EXECUTOR.toLowerCase()) || !owners.includes(MENSUR.toLowerCase())) abort("owners inattendus");
  const onchainHash = await safe.getTransactionHash(
    message.to, message.value, message.data, message.operation,
    message.safeTxGas, message.baseGas, message.gasPrice, message.gasToken, message.refundReceiver, message.nonce
  );
  if (onchainHash.toLowerCase() !== EXPECTED_HASH.toLowerCase()) abort("hash on-chain != attendu");

  const vrf = new ethers.Contract(P.VRF, P.VRF_IFACE.fragments, provider);
  const subBefore = await vrf.getSubscription(P.SUB);
  if (subBefore.subOwner.toLowerCase() !== EXECUTOR.toLowerCase()) abort("proprietaire VRF inattendu avant execute: " + subBefore.subOwner);
  if (subBefore.subOwner.toLowerCase() === P.SAFE.toLowerCase()) abort("le Safe est deja proprietaire, stop");

  const confs = tx.confirmations || [];
  if (confs.length < 2) abort("moins de 2 confirmations: " + confs.length);
  const recovered = confs.map((c) => {
    const rec = recoverOwner(EXPECTED_HASH, c.signature, message);
    if (rec.owner.toLowerCase() !== c.owner.toLowerCase()) {
      abort("signature ne correspond pas au owner declare " + c.owner + " != " + rec.owner);
    }
    return { owner: rec.owner, method: rec.method, v: rec.v, signature: c.signature };
  });
  const haveDeployer = recovered.some((r) => r.owner.toLowerCase() === EXECUTOR.toLowerCase());
  const haveMensur = recovered.some((r) => r.owner.toLowerCase() === MENSUR.toLowerCase());
  if (!haveDeployer || !haveMensur) abort("il manque une signature valide (deployeur ou Mensur)");

  const sorted = recovered
    .filter((r) => r.owner.toLowerCase() === EXECUTOR.toLowerCase() || r.owner.toLowerCase() === MENSUR.toLowerCase())
    .sort((a, b) => (a.owner.toLowerCase() < b.owner.toLowerCase() ? -1 : 1));
  if (sorted.length !== 2) abort("tri signatures: attendu 2");
  if (sorted[0].owner.toLowerCase() !== MENSUR.toLowerCase()) abort("ordre attendu: Mensur puis deployeur");
  const signatures = ethers.concat(sorted.map((s) => s.signature));

  const args = [
    message.to,
    message.value,
    message.data,
    message.operation,
    message.safeTxGas,
    message.baseGas,
    message.gasPrice,
    message.gasToken,
    message.refundReceiver,
    signatures,
  ];

  try {
    await safe.execTransaction.staticCall(...args, { from: wallet.address });
  } catch (e) {
    abort("simulation execTransaction echouee: " + (e.shortMessage || e.message));
  }

  let gasLimit;
  try {
    const est = await safe.execTransaction.estimateGas(...args);
    gasLimit = (est * 130n) / 100n;
    if (gasLimit < 300000n) gasLimit = 300000n;
  } catch (e) {
    gasLimit = 800000n;
  }

  const sent = await safe.execTransaction(...args, { gasLimit });
  const receipt = await sent.wait();
  if (!receipt || receipt.status !== 1) abort("transaction echouee, status=" + (receipt && receipt.status));

  const nonceAfter = await safe.nonce();
  if (nonceAfter !== 5n) abort("apres execution, nonce Safe != 5: " + nonceAfter);

  const subAfter = await vrf.getSubscription(P.SUB);
  if (subAfter.subOwner.toLowerCase() !== P.SAFE.toLowerCase()) {
    abort("proprietaire VRF apres execute != Safe de test: " + subAfter.subOwner);
  }

  const block = await provider.getBlock(receipt.blockNumber);
  const out = {
    ok: true,
    chainId: Number(net.chainId),
    testnetSafe: P.SAFE,
    mainnetSafeUntouched: P.MAINNET_SAFE,
    executedNonce: 4,
    nonceAfter: nonceAfter.toString(),
    didNotExecuteTimelock: true,
    safeTxHash: EXPECTED_HASH,
    txHash: receipt.hash,
    blockNumber: receipt.blockNumber,
    blockTimestamp: block.timestamp,
    executedAtZurich: zTime(block.timestamp),
    executor: wallet.address,
    signaturesUsed: sorted.map((s) => ({ owner: s.owner, method: s.method })),
    gasUsed: receipt.gasUsed.toString(),
    vrfCoordinator: P.VRF,
    vrfSubscriptionId: String(P.SUB),
    vrfOwnerBefore: subBefore.subOwner,
    vrfOwnerAfter: subAfter.subOwner,
  };
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => {
  console.error(redact(e && e.message ? e.message : e));
  process.exit(1);
});
