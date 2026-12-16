// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @dev Audit probe only. Not a production token.
///      `mode` 0: constant 1% fee on every user transfer (the case createJob already rejects).
///      `mode` 1: exact transfer when the value is large, half-delivery on small transfers into `market`
///      (a bond-sized transfer). Job creation can pass the balance check; a later bond pull does not.
contract AuditConditionalFeeToken is ERC20 {
    address public market;
    uint8 public mode;

    constructor() ERC20("Audit Fee Probe", "AFP") {}

    function decimals() public pure override returns (uint8) {
        return 6;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function configure(address market_, uint8 mode_) external {
        market = market_;
        mode = mode_;
    }

    function _update(address from, address to, uint256 value) internal override {
        if (from != address(0) && to != address(0) && value > 0) {
            if (mode == 0) {
                uint256 fee = value / 100;
                if (fee > 0) {
                    super._update(from, to, value - fee);
                    super._update(from, address(0xdead), fee);
                    return;
                }
            } else if (mode == 1 && to == market && value <= 200e6) {
                uint256 fee = value / 2;
                super._update(from, to, value - fee);
                super._update(from, address(0xdead), fee);
                return;
            }
        }
        super._update(from, to, value);
    }
}
