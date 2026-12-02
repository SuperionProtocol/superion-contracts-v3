// Read-only Base Sepolia: reports whether the scheduled USDC whitelist can be executed.
// Does NOT execute. Prints the earliest Zurich time when execute becomes possible.
const { ethers } = require("ethers");
const P = require("./usdc-whitelist-params.cjs");

const RPC = process.env.RPC || "https://base-sepolia-rpc.publicnode.com";

async function main() {
  P.assertTestnetOnly();
  const p = P.build();
  const provider = new ethers.JsonRpcProvider(RPC, P.CHAIN_ID);
  const net = await provider.getNetwork();
  if (net.chainId !== BigInt(P.CHAIN_ID)) throw new Error("pas Base Sepolia");
  const tl = new ethers.Contract(P.TIMELOCK, P.TL_IFACE.fragments, provider);
  const market = new ethers.Contract(P.MARKET, P.MARKET_IFACE.fragments, provider);
  const safe = new ethers.Contract(P.SAFE, [
    "function nonce() view returns (uint256)",
    "function getThreshold() view returns (uint256)",
    "function getOwners() view returns (address[])",
  ], provider);
  const vrf = new ethers.Contract(P.VRF, P.VRF_IFACE.fragments, provider);
  const opId = await tl.hashOperation(P.MARKET, 0n, p.setPaymentTokenCalldata, P.PREDECESSOR, P.SALT);
  const ts = await tl.getTimestamp(opId);
  const block = await provider.getBlock("latest");
  const tok = await market.paymentTokens(P.USDC);
  let sub;
  try { sub = await vrf.getSubscription(P.SUB); } catch (e) { sub = { error: e.shortMessage || e.message }; }
  const eta = Number(ts);
  const readyAt = eta > 1 ? eta : null;
  const z = (u) => new Date(u * 1000).toLocaleString("fr-CH", { timeZone: "Europe/Zurich", dateStyle: "full", timeStyle: "long" });
  const out = {
    chainId: net.chainId.toString(),
    block: block.number,
    nowUnix: block.timestamp,
    nowZurich: z(block.timestamp),
    operationId: opId,
    isOperation: await tl.isOperation(opId),
    isOperationPending: await tl.isOperationPending(opId),
    isOperationReady: await tl.isOperationReady(opId),
    isOperationDone: await tl.isOperationDone(opId),
    timestamp: ts.toString(),
    earliestExecuteZurich: readyAt && readyAt > 1 ? z(readyAt) : "pas encore planifie (schedule non execute)",
    secondsUntilReady: readyAt && readyAt > 1 ? Math.max(0, readyAt - block.timestamp) : null,
    paymentTokensUSDC: { allowed: tok.allowed, maxBudget: tok.maxBudget.toString(), superPerUnit: tok.superPerUnit.toString() },
    safeNonce: (await safe.nonce()).toString(),
    safeThreshold: (await safe.getThreshold()).toString(),
    safeOwners: await safe.getOwners(),
    vrfOwner: sub.subOwner || sub.error,
    vrfNativeBalance: sub.nativeBalance ? ethers.formatEther(sub.nativeBalance) : undefined,
  };
  console.log(JSON.stringify(out, null, 2));
}

main().catch((e) => { console.error(e); process.exit(1); });
