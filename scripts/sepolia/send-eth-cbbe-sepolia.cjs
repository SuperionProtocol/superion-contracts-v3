// TESTNET ONLY: send 0.005 ETH on Base Sepolia (84532) from deployer to 0xCbbe...
// Never touches mainnet or the mainnet Safe. Never prints keys.
const fs = require("fs");
const { ethers } = require("ethers");

const CHAIN = 84532n;
const RPC = process.env.RPC || "https://base-sepolia-rpc.publicnode.com";
const FROM = "0xE60322A5543C2bAD26115053B586d9679F4A939f";
const TO = "0xCbbe3094345D4aB47dD6e23bcD893927566B6938";
const MAINNET_SAFE = "0xB633ae886bbb0939E0cB7130be0D367CED9f87D4";
const AMOUNT = ethers.parseEther("0.005");

function abort(m) { throw new Error("ABORT: " + m); }
function redact(s) { return String(s).replace(/0x[a-fA-F0-9]{64}\b/g, "0x[redacted]"); }

const env = Object.fromEntries(fs.readFileSync("/workspace/superion-deploy/.env", "utf8").split(/\r?\n/)
  .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
if (!env.PRIVATE_KEY) abort("no key");

(async () => {
  if (TO.toLowerCase() === MAINNET_SAFE.toLowerCase()) abort("recipient is mainnet Safe");
  const provider = new ethers.JsonRpcProvider(RPC, Number(CHAIN));
  const net = await provider.getNetwork();
  if (net.chainId !== CHAIN) abort("chainId=" + net.chainId);
  if (Number(net.chainId) === 8453) abort("mainnet");
  const wallet = new ethers.Wallet(env.PRIVATE_KEY, provider);
  if (wallet.address !== FROM) abort("signer " + wallet.address);
  const beforeFrom = await provider.getBalance(FROM);
  const beforeTo = await provider.getBalance(TO);
  if (beforeFrom < AMOUNT + ethers.parseEther("0.0001")) abort("solde deployeur insuffisant: " + ethers.formatEther(beforeFrom));
  const tx = await wallet.sendTransaction({ to: TO, value: AMOUNT, chainId: CHAIN });
  const rec = await tx.wait();
  if (rec.status !== 1) abort("tx failed " + rec.hash);
  const net2 = await provider.getNetwork();
  if (net2.chainId !== CHAIN) abort("chain changed");
  const afterFrom = await provider.getBalance(FROM);
  const afterTo = await provider.getBalance(TO);
  if (afterTo < AMOUNT) abort("solde destinataire inattendu");
  console.log(JSON.stringify({
    ok: true,
    chainId: net2.chainId.toString(),
    txHash: rec.hash,
    blockNumber: rec.blockNumber,
    status: rec.status,
    from: FROM,
    to: TO,
    amountEth: "0.005",
    cbbeBefore: ethers.formatEther(beforeTo),
    cbbeAfter: ethers.formatEther(afterTo),
    deployerAfter: ethers.formatEther(afterFrom),
    explorer: "https://sepolia.basescan.org/tx/" + rec.hash,
  }, null, 2));
})().catch((e) => { console.error(redact(e && e.message ? e.message : e)); process.exit(1); });
