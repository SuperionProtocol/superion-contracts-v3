// FORK SIMULATION ONLY (Base Sepolia). Nothing is broadcast to a live network.
const base = require("./hardhat.config.cjs");
const url = process.env.RPC || "https://base-sepolia-rpc.publicnode.com";
module.exports = {
  ...base,
  defaultNetwork: "hardhat",
  networks: {
    hardhat: {
      chainId: 84532,
      hardfork: "osaka",
      forking: { url },
      chains: {
        84532: {
          hardforkHistory: {
            shanghai: 0,
            cancun: 1,
            prague: 2,
            osaka: 3,
          },
        },
      },
    },
  },
};
