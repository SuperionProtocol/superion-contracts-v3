// FORK SEULEMENT (rien diffuse) : rejoue les 3 fichiers Safe avec le Safe de test impersonne.
const fs = require("fs"), path = require("path"); const { ethers, network } = require("hardhat");
(async () => {
  await network.provider.send("hardhat_mine", ["0x1"]);
  if ((await ethers.provider.getNetwork()).chainId !== 84532n || network.name !== "hardhat") throw new Error("fork seulement");
  const dir = path.join(__dirname, "../../deployments/safe-v3-hardened-2026-12-02"), R = JSON.parse(fs.readFileSync(path.join(dir, "calldata-record.json")));
  await network.provider.request({ method: "hardhat_impersonateAccount", params: [R.safe] }); await network.provider.send("hardhat_setBalance", [R.safe, "0xDE0B6B3A7640000"]);
  const safe = await ethers.getSigner(R.safe), out = {};
  const coord = new ethers.Contract(R.coordinator, ["function acceptSubscriptionOwnerTransfer(uint256)", "function getSubscription(uint256) view returns (uint96,uint96,uint64,address,address[])"], safe);
  await (await coord.acceptSubscriptionOwnerTransfer(R.subscriptionId)).wait(); out.vrfOwnerAfter = (await coord.getSubscription(R.subscriptionId))[3];
  const tl = new ethers.Contract(R.timelock, ["function schedule(address,uint256,bytes,bytes32,bytes32,uint256)", "function execute(address,uint256,bytes,bytes32,bytes32) payable", "function isOperationReady(bytes32) view returns (bool)"], safe);
  await (await tl.schedule(R.market, 0, R.setPaymentTokenData, R.predecessor, R.salt, R.delay)).wait();
  try { await (await tl.execute(R.market, 0, R.setPaymentTokenData, R.predecessor, R.salt)).wait(); out.earlyExecute = "PASSE (anormal)"; } catch { out.earlyExecute = "refuse (normal)"; }
  await network.provider.send("evm_increaseTime", [172801]); await network.provider.send("evm_mine", []);
  out.readyAfter48h = await tl.isOperationReady(R.operationId);
  await (await tl.execute(R.market, 0, R.setPaymentTokenData, R.predecessor, R.salt)).wait();
  const m = new ethers.Contract(R.market, ["function paymentTokens(address) view returns (bool,uint256,uint256)"], ethers.provider);
  try { out.usdcAfter = (await m.paymentTokens("0x036CbD53842c5426634e7929541eC2318f3dCF7e")).map(String); } catch (e) { out.usdcAfter = "lecture paymentTokens impossible: " + e.shortMessage; }
  fs.writeFileSync(path.join(dir, "fork-simulation-result.json"), JSON.stringify(out, null, 2)); console.log(JSON.stringify(out));
})().catch((e) => { console.error(e.shortMessage || e.message); process.exit(1); });
