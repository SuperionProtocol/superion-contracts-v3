// Shared constants and encoders for the NEW V3-fees USDC whitelist on Base Sepolia.
// TESTNET ONLY. Never references the mainnet Safe as a signing target.
const { ethers } = require("ethers");

const CHAIN_ID = 84532;
const MARKET = "0x5008803935b71E78F1b1dE154F4D5c85009995Ff";
const TIMELOCK = "0x0b853CA97C741688e589344a95156711075c633E";
const SAFE = "0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6";
const MAINNET_SAFE = "0xB633ae886bbb0939E0cB7130be0D367CED9f87D4";
const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
const FD = "0x769d47C5428DDC50B3B06FD51715A8080D204168";
const VRF = "0x5C210eF41CD1a72de73bF76eC39637bB0d3d7BEE";
const SUB = "3790719523823304257939090255427224475723300577660448320862863492428949830909";
const DEPLOYER = "0xE60322A5543C2bAD26115053B586d9679F4A939f";
const GUARD = "0x8B0Be82fB1F3b7405524AB3be6a8955ea78FED12";
const DELAY = 172800;
const MAX_BUDGET = 3000000000n; // 3_000 USDC (6 decimals)
const SUPER_PER_UNIT = 10n ** 12n; // 1 USDC = 1 SUPER
const SALT = ethers.keccak256(ethers.toUtf8Bytes("superion-v3-fees-usdc-whitelist-2026-11-26"));
const PREDECESSOR = ethers.ZeroHash;

const MARKET_IFACE = new ethers.Interface([
  "function setPaymentToken(address token, bool allowed, uint256 maxBudget, uint256 superPerUnit)",
  "function paymentTokens(address) view returns (bool allowed, uint256 maxBudget, uint256 superPerUnit)",
  "function maxJobBudgetForToken(address) view returns (uint256)",
  "function createJobWithToken(address paymentToken, uint256 budget, uint256 duration, string jobURI) returns (uint256)",
  "function assignJob(uint256 jobId)",
  "function submitResult(uint256 jobId, string resultURI)",
  "function finalizeJob(uint256 jobId)",
  "function effectiveProtectedDeadline(uint256 jobId) view returns (uint256)",
  "function jobs(uint256) view returns (address creator, address provider, uint256 budget, uint256 lockedStake, uint64 deadline, uint64 challengeDeadline, uint8 status, uint16 feeBps, uint16 burnShareBps, uint16 treasuryShareBps)",
  "function hasRole(bytes32,address) view returns (bool)",
]);
const TL_IFACE = new ethers.Interface([
  "function schedule(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt, uint256 delay)",
  "function execute(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt)",
  "function hashOperation(address target, uint256 value, bytes data, bytes32 predecessor, bytes32 salt) view returns (bytes32)",
  "function isOperation(bytes32) view returns (bool)",
  "function isOperationPending(bytes32) view returns (bool)",
  "function isOperationReady(bytes32) view returns (bool)",
  "function isOperationDone(bytes32) view returns (bool)",
  "function getTimestamp(bytes32) view returns (uint256)",
  "function getMinDelay() view returns (uint256)",
]);
const VRF_IFACE = new ethers.Interface([
  "function acceptSubscriptionOwnerTransfer(uint256 subId)",
  "function getSubscription(uint256 subId) view returns (uint256 balance, uint96 nativeBalance, uint64 reqCount, address subOwner, address[] consumers)",
]);
const GUARD_ABI = [
  "function checkTransaction(address to,uint256 value,bytes data,uint8 operation,uint256 safeTxGas,uint256 baseGas,uint256 gasPrice,address gasToken,address payable refundReceiver,bytes signatures,address msgSender) view",
];

function assertTestnetOnly() {
  if (SAFE.toLowerCase() === MAINNET_SAFE.toLowerCase()) throw new Error("ABORT: test Safe equals mainnet Safe");
  if (MARKET.toLowerCase() === MAINNET_SAFE.toLowerCase()) throw new Error("ABORT: market equals mainnet Safe");
  if (TIMELOCK.toLowerCase() === MAINNET_SAFE.toLowerCase()) throw new Error("ABORT: timelock equals mainnet Safe");
}

function build() {
  assertTestnetOnly();
  const setPaymentTokenCalldata = MARKET_IFACE.encodeFunctionData("setPaymentToken", [
    USDC, true, MAX_BUDGET, SUPER_PER_UNIT,
  ]);
  const scheduleCalldata = TL_IFACE.encodeFunctionData("schedule", [
    MARKET, 0n, setPaymentTokenCalldata, PREDECESSOR, SALT, DELAY,
  ]);
  const executeCalldata = TL_IFACE.encodeFunctionData("execute", [
    MARKET, 0n, setPaymentTokenCalldata, PREDECESSOR, SALT,
  ]);
  const vrfAcceptCalldata = VRF_IFACE.encodeFunctionData("acceptSubscriptionOwnerTransfer", [SUB]);
  return {
    chainId: CHAIN_ID,
    market: MARKET,
    timelock: TIMELOCK,
    testnetSafe: SAFE,
    mainnetSafeDoNotTouch: MAINNET_SAFE,
    usdc: USDC,
    feeDistributor: FD,
    vrfCoordinator: VRF,
    vrfSubscriptionId: SUB,
    delaySeconds: DELAY,
    maxBudget: MAX_BUDGET.toString(),
    superPerUnit: SUPER_PER_UNIT.toString(),
    salt: SALT,
    predecessor: PREDECESSOR,
    setPaymentTokenCalldata,
    scheduleCalldata,
    executeCalldata,
    vrfAcceptCalldata,
  };
}

function txBuilder({ name, description, to, method, inputs, values, data = null }) {
  return {
    version: "1.0",
    chainId: String(CHAIN_ID),
    createdAt: Date.now(),
    meta: {
      name,
      description,
      txBuilderVersion: "1.16.5",
      createdFromSafeAddress: SAFE,
    },
    transactions: [
      {
        to,
        value: "0",
        data,
        contractMethod: { name: method, payable: false, inputs },
        contractInputsValues: values,
      },
    ],
  };
}

function scheduleJson(p) {
  return txBuilder({
    name: "Superion V3-fees Base Sepolia : planifier l'activation USDC (schedule, 48 h)",
    description:
      "Safe de TEST uniquement : 0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6 sur Base Sepolia (chainId 84532). NE PAS utiliser le Safe principal 0xB633ae886bbb0939E0cB7130be0D367CED9f87D4. Cette etape planifie setPaymentToken(USDC officiel Circle, autorise, max 3000 USDC, 1 USDC = 1 SUPER) via le Timelock 48 h du nouveau marche 0x5008803935b71E78F1b1dE154F4D5c85009995Ff. Une seule transaction (CALL, pas de MultiSend). Apres execution, attendre 48 heures puis importer safe_batch_execute_usdc_v3fees.json.",
    to: TIMELOCK,
    method: "schedule",
    inputs: [
      { internalType: "address", name: "target", type: "address" },
      { internalType: "uint256", name: "value", type: "uint256" },
      { internalType: "bytes", name: "data", type: "bytes" },
      { internalType: "bytes32", name: "predecessor", type: "bytes32" },
      { internalType: "bytes32", name: "salt", type: "bytes32" },
      { internalType: "uint256", name: "delay", type: "uint256" },
    ],
    values: {
      target: MARKET,
      value: "0",
      data: p.setPaymentTokenCalldata,
      predecessor: PREDECESSOR,
      salt: SALT,
      delay: String(DELAY),
    },
  });
}

function executeJson(p) {
  return txBuilder({
    name: "Superion V3-fees Base Sepolia : executer l'activation USDC (execute, apres 48 h)",
    description:
      "Safe de TEST uniquement : 0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6 sur Base Sepolia (chainId 84532). NE PAS utiliser le Safe principal. A n'importer QU'APRES 48 heures suivant l'execution du schedule. Meme target, data, predecessor et salt que le schedule.",
    to: TIMELOCK,
    method: "execute",
    inputs: [
      { internalType: "address", name: "target", type: "address" },
      { internalType: "uint256", name: "value", type: "uint256" },
      { internalType: "bytes", name: "data", type: "bytes" },
      { internalType: "bytes32", name: "predecessor", type: "bytes32" },
      { internalType: "bytes32", name: "salt", type: "bytes32" },
    ],
    values: {
      target: MARKET,
      value: "0",
      data: p.setPaymentTokenCalldata,
      predecessor: PREDECESSOR,
      salt: SALT,
    },
  });
}

function vrfAcceptJson(p) {
  return txBuilder({
    name: "Superion V3-fees Base Sepolia : accepter la propriete de l'abonnement VRF",
    description:
      "Safe de TEST uniquement : 0xFEAdc7024F99C9ef9fE7580Ed2543d57C26a4Cb6 sur Base Sepolia (chainId 84532). NE PAS utiliser le Safe principal. Appel DIRECT au coordinateur Chainlink VRF 2.5 (pas via le Timelock). Une seule transaction (CALL). Import a part, jamais dans le meme lot MultiSend que le schedule (la garde du Safe bloque le DELEGATECALL).",
    to: VRF,
    method: "acceptSubscriptionOwnerTransfer",
    data: p.vrfAcceptCalldata,
    inputs: [{ internalType: "uint256", name: "subId", type: "uint256" }],
    values: { subId: SUB },
  });
}

module.exports = {
  CHAIN_ID, MARKET, TIMELOCK, SAFE, MAINNET_SAFE, USDC, FD, VRF, SUB, DEPLOYER, GUARD,
  DELAY, MAX_BUDGET, SUPER_PER_UNIT, SALT, PREDECESSOR,
  MARKET_IFACE, TL_IFACE, VRF_IFACE, GUARD_ABI,
  assertTestnetOnly, build, scheduleJson, executeJson, vrfAcceptJson,
};
