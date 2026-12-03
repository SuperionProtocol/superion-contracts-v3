// Verification Basescan (lecture + envoi du code source seulement, aucune transaction). Cle API lue par la config, jamais affichee.
const fs = require("fs"), path = require("path"), { execFileSync } = require("child_process");
const D = JSON.parse(fs.readFileSync(path.join(__dirname, "../../deployments/v3-hardened-f1f2-a622955-2026-12-03.baseSepolia.json")));
const dir = path.join(__dirname, "../../deployments/verify-args-f1f2-2026-12-03"); fs.mkdirSync(dir, { recursive: true });
const ca = D.constructorArgs, mk = ca.marketplaceV3;
const jobs = [
  ["stakingV3", "contracts/v2/SuperionStakingV2.sol:SuperionStakingV2", ca.stakingV3],
  ["seatModule", "contracts/v3/SuperionMarketV3Seats.sol:SuperionMarketV3Seats", ca.seatModule || []],
  ["feeDistributor", "contracts/fees/SuperionFeeDistributor.sol:SuperionFeeDistributor", ca.feeDistributor],
  ["governanceTimelock", "contracts/governance/SuperionGovernanceTimelock.sol:SuperionGovernanceTimelock", ca.governanceTimelock],
  ["marketplaceV3", "contracts/v3/SuperionJobMarketplaceV3.sol:SuperionJobMarketplaceV3", mk],
  ["drawEngine", "contracts/vrf/FrozenVrfDraw.sol:FrozenVrfDraw", [mk[7]]],
  ["missionTerms", "contracts/terms/MissionTerms.sol:MissionTerms", [mk[6]]],
];
const res = {};
for (const [k, fq, args] of jobs) {
  const f = path.join(dir, k + ".cjs"); fs.writeFileSync(f, "module.exports=" + JSON.stringify(args) + ";\n");
  let o; try { o = execFileSync("npx", ["hardhat", "verify", "--config", "hardhat.sepolia-verify.cjs", "--network", "baseSepolia", "--contract", fq, "--constructor-args", f, D.contracts[k]], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }
  catch (e) { o = (e.stdout || "") + (e.stderr || ""); }
  const ok = /Successfully verified|already been verified|Already Verified/i.test(o);
  res[k] = { address: D.contracts[k], basescan: ok, link: "https://sepolia.basescan.org/address/" + D.contracts[k] + "#code" };
  console.log(k, D.contracts[k], ok ? "VERIFIE" : "NON VERIFIE", ok ? "" : o.split("\n").filter((l) => /rror|fail|mismatch/i.test(l) && !/sourcify/i.test(l)).slice(0, 3).join(" | "));
}
fs.writeFileSync(path.join(dir, "result.json"), JSON.stringify(res, null, 2));
