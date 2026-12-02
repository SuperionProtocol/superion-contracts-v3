// DRY-RUN ONLY: local fork of Base Sepolia. Nothing is broadcast. No key.
const base = require("./hardhat.config.cjs");
module.exports = { ...base, defaultNetwork: "hardhat", networks: { hardhat: { chainId: 84532, hardfork: "cancun",
  forking: { url: process.env.RPC || "https://base-sepolia-rpc.publicnode.com" },
  chains: { 84532: { hardforkHistory: { berlin: 0, london: 0, merge: 0, shanghai: 0, cancun: 0 } } } } } };
