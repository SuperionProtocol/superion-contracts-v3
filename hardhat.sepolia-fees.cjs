// TESTNET ONLY: Base Sepolia (84532). Same compiler settings as hardhat.config.cjs.
// The deployer key is read from /workspace/superion-deploy/.env (existing testnet deployer setup) and never printed.
const fs = require("fs");
const env = Object.fromEntries(fs.readFileSync("/workspace/superion-deploy/.env", "utf8").split(/\r?\n/)
  .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
const local = require("./hardhat.config.cjs");
module.exports = {
  ...local,
  defaultNetwork: "baseSepolia",
  networks: {
    hardhat: local.networks.hardhat,
    baseSepolia: { url: "https://sepolia.base.org", chainId: 84532, accounts: env.PRIVATE_KEY ? [env.PRIVATE_KEY] : [], gasMultiplier: 1.3 },
  },
  sourcify: { enabled: false },
};
