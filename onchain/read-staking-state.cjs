// READ-ONLY: eth_call / eth_getBlockByNumber only. No signer, no transactions.
const { ethers } = require("ethers");
const abi = [
  "function totalSupply() view returns (uint256)",
  "function queuedRewards() view returns (uint256)",
  "function totalRewardsOwed() view returns (uint256)",
  "function totalUnbonding() view returns (uint256)",
  "function rewardPerTokenStored() view returns (uint256)",
  "function rewardEligibilityDelay() view returns (uint256)",
  "function superToken() view returns (address)",
];
const erc20 = ["function balanceOf(address) view returns (uint256)"];
const targets = [
  ["Base mainnet", "https://base-rpc.publicnode.com", { "StakingV2 (mainnet, site live)": "0x92D9287B2aE16630d1b3b0fca26Aa0f09c957528" }],
  ["Base Sepolia", "https://sepolia.base.org", {
    "StakingV2 (V2.0)": "0x3BB43582ABca413d43a21F0E83C03FB242d6A2d2",
    "StakingV2.1": "0xA4924DF82bb5bE5C1357A3DA3b0657A3d5dC4630",
    "Staking V3 stack": "0xD60AD2FD5AD8DA6ED1Dbe262e025f26487C82713",
    "Staking V3 trois-limites": "0x167Eb56De6409e26980C84Cd943ca8f9C8fE755E",
    "Staking V3 usdc": "0x0D62DcA9fEA96af25Bf16B69E71F6D88332A6f99",
    "Staking V3 fees": "0x81184cF6728Dc30a49806bb0910cd3570B739842",
  }],
];
(async () => {
  for (const [net, url, cs] of targets) {
    const p = new ethers.JsonRpcProvider(url);
    const blk = await p.getBlock("latest");
    const bt = blk.number;
    console.log(`\n== ${net} block ${bt} (${new Date(Number(blk.timestamp) * 1000).toISOString()})`);
    for (const [name, addr] of Object.entries(cs)) {
      const c = new ethers.Contract(addr, abi, p);
      const r = {};
      for (const f of ["totalSupply", "queuedRewards", "totalRewardsOwed", "totalUnbonding", "rewardPerTokenStored", "rewardEligibilityDelay", "superToken"]) {
        try { r[f] = (await c[f]({ blockTag: bt })).toString(); } catch (e) { r[f] = "n/a"; }
      }
      try { const t = new ethers.Contract(r.superToken, erc20, p); r.superBalance = (await t.balanceOf(addr, { blockTag: bt })).toString(); } catch (e) { r.superBalance = "n/a"; }
      console.log(name, addr, JSON.stringify(r));
    }
  }
})();
