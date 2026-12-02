// Writes Safe Transaction Builder JSON files and a calldata record. No network send, no keys.
const fs = require("fs");
const path = require("path");
const { ethers } = require("ethers");
const P = require("./usdc-whitelist-params.cjs");

const OUT = path.join(__dirname, "../../deployments/safe-usdc-whitelist");

function main() {
  P.assertTestnetOnly();
  const p = P.build();
  const decodedSet = P.MARKET_IFACE.decodeFunctionData("setPaymentToken", p.setPaymentTokenCalldata);
  if (decodedSet.token.toLowerCase() !== P.USDC.toLowerCase()) throw new Error("USDC mismatch");
  if (decodedSet.allowed !== true) throw new Error("allowed != true");
  if (decodedSet.maxBudget !== P.MAX_BUDGET) throw new Error("maxBudget mismatch");
  if (decodedSet.superPerUnit !== P.SUPER_PER_UNIT) throw new Error("superPerUnit mismatch");
  if (!p.setPaymentTokenCalldata.startsWith("0xe2795f51")) throw new Error("setPaymentToken selector");
  if (!p.scheduleCalldata.startsWith("0x01d5062a")) throw new Error("schedule selector unexpected: " + p.scheduleCalldata.slice(0, 10));
  if (!p.executeCalldata.startsWith("0x134008d3")) throw new Error("execute selector unexpected: " + p.executeCalldata.slice(0, 10));
  if (!p.vrfAcceptCalldata.startsWith("0xb2a7cac5")) throw new Error("vrf accept selector unexpected: " + p.vrfAcceptCalldata.slice(0, 10));
  if (p.setPaymentTokenCalldata.toLowerCase().includes(P.MAINNET_SAFE.slice(2).toLowerCase())) throw new Error("mainnet Safe leaked into calldata");

  const schedule = P.scheduleJson(p);
  const execute = P.executeJson(p);
  const vrf = P.vrfAcceptJson(p);
  fs.mkdirSync(OUT, { recursive: true });
  fs.writeFileSync(path.join(OUT, "safe_batch_schedule_usdc_v3fees.json"), JSON.stringify(schedule, null, 2) + "\n");
  fs.writeFileSync(path.join(OUT, "safe_batch_execute_usdc_v3fees.json"), JSON.stringify(execute, null, 2) + "\n");
  fs.writeFileSync(path.join(OUT, "safe_batch_vrf_accept_v3fees.json"), JSON.stringify(vrf, null, 2) + "\n");

  // Offline hashOperation (same as OZ TimelockController): keccak256(abi.encode(target, value, data, predecessor, salt))
  const opId = ethers.keccak256(
    ethers.AbiCoder.defaultAbiCoder().encode(
      ["address", "uint256", "bytes", "bytes32", "bytes32"],
      [P.MARKET, 0n, p.setPaymentTokenCalldata, P.PREDECESSOR, P.SALT]
    )
  );
  const record = {
    ...p,
    operationIdOffline: opId,
    notes: {
      whyNotMultisend: "La garde du Safe de test (0x8B0Be82fB1F3b7405524AB3be6a8955ea78FED12) refuse tout DELEGATECALL. Le Transaction Builder de Safe emballe plusieurs appels via MultiSend en DELEGATECALL. Donc schedule et accept VRF doivent etre deux transactions Safe separees (CALL, operation 0).",
      setMinSuperPerUnit: "Non inclus. Inutile pour ouvrir et finaliser une mission USDC (la part brulee 0,5 % reste en reserve tant qu'il n'y a pas de routeur de rachat). Admin = le Timelock, donc 48 h de plus si on le fait plus tard.",
      expectedNonceSchedule: 3,
      expectedNonceVrfIfSecond: 4,
    },
  };
  fs.writeFileSync(path.join(OUT, "calldata-record.json"), JSON.stringify(record, null, 2) + "\n");
  console.log(JSON.stringify({
    ok: true,
    out: OUT,
    salt: p.salt,
    operationIdOffline: opId,
    setPaymentTokenSelector: p.setPaymentTokenCalldata.slice(0, 10),
    scheduleSelector: p.scheduleCalldata.slice(0, 10),
    executeSelector: p.executeCalldata.slice(0, 10),
    vrfAcceptSelector: p.vrfAcceptCalldata.slice(0, 10),
    files: [
      "safe_batch_schedule_usdc_v3fees.json",
      "safe_batch_execute_usdc_v3fees.json",
      "safe_batch_vrf_accept_v3fees.json",
      "calldata-record.json",
    ],
  }, null, 2));
}

main();
