// LECTURE SEULE (aucune cle, aucune transaction) : verification on-chain de la V3 durcie a622955 F1+F2 sur Base Sepolia.
const fs = require("fs"), path = require("path"); const { ethers } = require("ethers");
const D = JSON.parse(fs.readFileSync(path.join(__dirname, "../../deployments/v3-hardened-f1f2-a622955-2026-12-03.baseSepolia.json")));
(async () => {
  const p = new ethers.JsonRpcProvider(process.env.RPC || "https://base-sepolia-rpc.publicnode.com", 84532, { staticNetwork: true, batchMaxCount: 1 });
  if ((await p.getNetwork()).chainId !== 84532n) throw new Error("pas Base Sepolia");
  const C = D.contracts, out = { checkedAt: new Date().toISOString(), block: await p.getBlockNumber(), code: {} };
  for (const [k, a] of Object.entries(C)) out.code[k] = (await p.getCode(a)).length > 2;
  const AC = ["function hasRole(bytes32,address) view returns (bool)"];
  const tl = new ethers.Contract(C.governanceTimelock, [...AC, "function officialMarket() view returns (address)", "function safe() view returns (address)", "function getMinDelay() view returns (uint256)", "function isProtectedRoleRevocation(bytes32,address) view returns (bool)", "function PROPOSER_ROLE() view returns (bytes32)", "function EXECUTOR_ROLE() view returns (bytes32)", "function CANCELLER_ROLE() view returns (bytes32)"], p);
  const st = new ethers.Contract(C.stakingV3, [...AC, "function queueRecipient() view returns (address)", "function totalSupply() view returns (uint256)"], p);
  const mk = new ethers.Contract(C.marketplaceV3, [...AC, "function paymentTokens(address) view returns (bool allowed,uint256 maxBudget,uint256 superPerUnit)", "function treasury() view returns (address)", "function seatModule() view returns (address)", "function feeDistributor() view returns (address)", "function drawEngine() view returns (address)", "function terms() view returns (address)", "function paused() view returns (bool)", "function PAUSER_ROLE() view returns (bytes32)", "function ARBITER_ROLE() view returns (bytes32)"], p);
  const OP = ethers.id("OPERATOR_ROLE"), AD = ethers.ZeroHash, dep = D.deployer, S = C.testnetSafe, TL = C.governanceTimelock, M = C.marketplaceV3;
  out.timelock = { officialMarket: await tl.officialMarket(), safe: await tl.safe(), minDelay: (await tl.getMinDelay()).toString(),
    protected_ADMIN_self: await tl.isProtectedRoleRevocation(AD, TL), protected_OPERATOR_market: await tl.isProtectedRoleRevocation(OP, M), protected_ADMIN_safe: await tl.isProtectedRoleRevocation(AD, S),
    safe_PROPOSER: await tl.hasRole(await tl.PROPOSER_ROLE(), S), safe_EXECUTOR: await tl.hasRole(await tl.EXECUTOR_ROLE(), S), safe_CANCELLER: await tl.hasRole(await tl.CANCELLER_ROLE(), S),
    self_ADMIN: await tl.hasRole(AD, TL), deployer_ADMIN: await tl.hasRole(AD, dep), deployer_PROPOSER: await tl.hasRole(await tl.PROPOSER_ROLE(), dep) };
  out.staking = { queueRecipient: await st.queueRecipient(), totalSupply: (await st.totalSupply()).toString(), market_OPERATOR: await st.hasRole(OP, M), timelock_ADMIN: await st.hasRole(AD, TL), deployer_ADMIN: await st.hasRole(AD, dep), deployer_OPERATOR: await st.hasRole(OP, dep) };
  const pt = await mk.paymentTokens(D.usdcToken);
  const MP = await mk.PAUSER_ROLE(), MA = await mk.ARBITER_ROLE();
  out.market = { usdc: { allowed: pt.allowed, maxBudget: pt.maxBudget.toString(), superPerUnit: pt.superPerUnit.toString() }, treasury: await mk.treasury(), seatModule: await mk.seatModule(), feeDistributor: await mk.feeDistributor(), drawEngine: await mk.drawEngine(), terms: await mk.terms(), paused: await mk.paused(),
    timelock_ADMIN: await mk.hasRole(AD, TL), safe_PAUSER: await mk.hasRole(MP, S), safe_ARBITER: await mk.hasRole(MA, S), deployer_ADMIN: await mk.hasRole(AD, dep), deployer_PAUSER: await mk.hasRole(MP, dep), deployer_ARBITER: await mk.hasRole(MA, dep) };
  const coord = new ethers.Contract(D.vrf.coordinator, ["function getSubscription(uint256) view returns (uint96 balance,uint96 nativeBalance,uint64 reqCount,address subOwner,address[] consumers)"], p);
  const sub = await coord.getSubscription(D.vrf.subscriptionId);
  out.vrf = { owner: sub.subOwner, nativeBalance: ethers.formatEther(sub.nativeBalance), consumers: sub.consumers };
  const ok = Object.values(out.code).every(Boolean) && out.timelock.officialMarket === M && out.staking.queueRecipient === TL && out.timelock.protected_ADMIN_self && out.timelock.protected_OPERATOR_market
    && out.staking.market_OPERATOR && out.staking.timelock_ADMIN && !out.staking.deployer_ADMIN && !out.staking.deployer_OPERATOR && out.market.timelock_ADMIN && !out.market.deployer_ADMIN && !out.market.deployer_PAUSER && !out.market.deployer_ARBITER
    && !out.timelock.deployer_ADMIN && !out.timelock.deployer_PROPOSER && out.timelock.safe === S && out.market.seatModule === C.seatModule;
  out.allChecksOk = ok;
  fs.writeFileSync(path.join(__dirname, "../../deployments/v3-hardened-f1f2-a622955-2026-12-03.onchain-check.json"), JSON.stringify(out, null, 2) + "\n");
  console.log(JSON.stringify(out, null, 1));
})().catch((e) => { console.error(e.message); process.exit(1); });
