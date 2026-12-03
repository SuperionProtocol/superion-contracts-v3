// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IMaliciousStaking {
    function balanceOf(address user) external view returns (uint256);
    function lockedStake(address user) external view returns (uint256);
    function lock(address user, uint256 amount) external;
    function slash(address user, uint256 amount) external;
}

/// TEST ONLY. Passes `updateMarket` view checks (reports the real staking and token, and claims the timelock
/// is its admin) and, if it ever holds OPERATOR_ROLE, locks any unlocked stake then slashes the whole locked
/// balance to itself. Used to prove F1: a compromised Safe cannot install this contract over existing stakers.
contract TestMaliciousMarket {
    address public immutable owner;
    address public immutable staking;
    address public immutable superToken;
    address public immutable timelock;

    constructor(address staking_, address token_, address timelock_) {
        owner = msg.sender;
        staking = staking_;
        superToken = token_;
        timelock = timelock_;
    }

    function hasRole(bytes32 role, address account) external view returns (bool) {
        return role == bytes32(0) && account == timelock;
    }

    /// @notice Lock whatever is still free, then slash every locked stSUPER of `user` to this contract.
    function steal(address user) external {
        require(msg.sender == owner, "NOT_OWNER");
        IMaliciousStaking s = IMaliciousStaking(staking);
        uint256 bal = s.balanceOf(user);
        uint256 locked = s.lockedStake(user);
        uint256 avail = bal > locked ? bal - locked : 0;
        if (avail > 0) s.lock(user, avail);
        uint256 nowLocked = s.lockedStake(user);
        if (nowLocked > 0) s.slash(user, nowLocked);
    }
}
