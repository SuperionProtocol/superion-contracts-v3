// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @dev TEST ONLY (FREEZE-2026-12-01): 6-decimal USDC mock with a Circle-style blacklist. Like FiatTokenV2,
///      transfer/transferFrom REVERT if the sender or the recipient is blacklisted.
contract MockUSDCBlacklist is ERC20 {
    mapping(address => bool) public isBlacklisted;
    constructor() ERC20("USD Coin (blacklist mock)", "USDC") {}
    function decimals() public pure override returns (uint8) { return 6; }
    function mint(address to, uint256 amount) external { _mint(to, amount); }
    function blacklist(address a) external { isBlacklisted[a] = true; }
    function unBlacklist(address a) external { isBlacklisted[a] = false; }
    function _update(address from, address to, uint256 value) internal override {
        require(!isBlacklisted[from] && !isBlacklisted[to], "Blacklistable: account is blacklisted");
        super._update(from, to, value);
    }
}
