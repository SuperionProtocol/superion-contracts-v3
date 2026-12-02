// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import "@openzeppelin/contracts/token/ERC20/IERC20.sol";

/// @dev TEST ONLY: 6-decimal USDC-like token with a blacklist (like Circle USDC) to test reverting transfers.
contract MockBlacklistUSDC is ERC20 {
    mapping(address => bool) public blacklisted;
    constructor() ERC20("USD Coin (blacklist mock)", "USDCb") {}
    function decimals() public pure override returns (uint8) { return 6; }
    function mint(address to, uint256 amount) external { _mint(to, amount); }
    function setBlacklisted(address a, bool b) external { blacklisted[a] = b; }
    function _update(address from, address to, uint256 value) internal override {
        require(!blacklisted[from] && !blacklisted[to], "blacklisted");
        super._update(from, to, value);
    }
}

/// @dev TEST ONLY: 6-decimal token that calls an arbitrary target on every transfer (reentrancy probe).
///      The callback result is recorded; the transfer itself never fails because of it.
contract MockHookToken is ERC20 {
    address public hookTarget;
    bytes public hookData;
    bool public lastHookOk;
    bytes public lastHookRet;
    uint256 public hookCalls;
    bool private _inHook;
    constructor() ERC20("Hook Token", "HOOK") {}
    function decimals() public pure override returns (uint8) { return 6; }
    function mint(address to, uint256 amount) external { _mint(to, amount); }
    function setHook(address target, bytes calldata data) external { hookTarget = target; hookData = data; }
    function _update(address from, address to, uint256 value) internal override {
        super._update(from, to, value);
        if (hookTarget != address(0) && !_inHook && from != address(0) && to != address(0)) {
            _inHook = true;
            (bool ok, bytes memory ret) = hookTarget.call(hookData);
            lastHookOk = ok;
            lastHookRet = ret;
            hookCalls += 1;
            _inHook = false;
        }
    }
}

interface IDistributorLike {
    function swapAndBurn(address token, uint256 amountIn, uint256 minSuperOut, uint256 deadline) external returns (uint256);
    function claim(uint8 kind, address token, uint256 e) external returns (uint256);
}

/// @dev TEST ONLY: swap adapter that "sells" tokenIn for pre-funded SUPER at a fixed rate (SUPER-wei per token
///      unit, 1e18-scaled). Modes simulate a bad market (less SUPER), a partial fill, an over-pull, and reentrancy.
contract MockBuybackRouter {
    IERC20 public immutable superToken;
    uint256 public rate;            // SUPER-wei out per token unit, scaled 1e18
    uint256 public pullBps = 10_000; // share of amountIn actually pulled
    bool public ignoreMinOut;       // a broken router that does not enforce minOut itself
    bool public reenter;
    bool public tryPullMore;
    bool public lastReenterOk;
    constructor(IERC20 _super, uint256 _rate) { superToken = _super; rate = _rate; }
    function setRate(uint256 r) external { rate = r; }
    function setPullBps(uint256 b) external { pullBps = b; }
    function setIgnoreMinOut(bool b) external { ignoreMinOut = b; }
    function setReenter(bool b) external { reenter = b; }
    function setTryPullMore(bool b) external { tryPullMore = b; }
    function swapExactInToSuper(address tokenIn, uint256 amountIn, uint256 minSuperOut, address to, uint256 deadline)
        external returns (uint256 out)
    {
        require(block.timestamp <= deadline, "deadline");
        if (reenter) {
            (bool ok,) = msg.sender.call(abi.encodeCall(IDistributorLike.swapAndBurn, (tokenIn, 1, 0, deadline)));
            lastReenterOk = ok;
            require(!ok, "reentrancy was possible");
        }
        uint256 pull = (amountIn * pullBps) / 10_000;
        if (tryPullMore) pull = amountIn + 1; // must fail: allowance is exactly amountIn
        IERC20(tokenIn).transferFrom(msg.sender, address(this), pull);
        out = (pull * rate) / 1e18;
        if (!ignoreMinOut) require(out >= minSuperOut, "router minOut");
        superToken.transfer(to, out);
    }
}
