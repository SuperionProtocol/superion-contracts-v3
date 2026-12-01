// TESTNET ONLY: explorer verification on Base Sepolia. Reads the API key from /workspace/superion-deploy/.env, never printed. No signing key used.
const fs = require("fs");
const env = Object.fromEntries(fs.readFileSync("/workspace/superion-deploy/.env", "utf8").split(/\r?\n/)
  .filter((l) => /^[A-Z_]+=/.test(l)).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).trim().replace(/^["']|["']$/g, "")]));
const local = require("./hardhat.config.cjs");
module.exports = { ...local, defaultNetwork: "baseSepolia",
  networks: { hardhat: local.networks.hardhat, baseSepolia: { url: "https://sepolia.base.org", chainId: 84532, accounts: [] } },
  etherscan: { apiKey: env.ETHERSCAN_API_KEY || env.BASESCAN_API_KEY || "" }, sourcify: { enabled: false } };
