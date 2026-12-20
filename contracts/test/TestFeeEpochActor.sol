// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IFeeEpochToken {
    function approve(address spender, uint256 amount) external returns (bool);
}

interface IFeeEpochStaking {
    function stake(uint256 amount) external;
}

interface IFeeEpochMarket {
    function registerVerifierWithStake(uint256 bond) external;
    function exitVerifier() external;
}

interface IFeeEpochDistributor {
    function checkIn() external returns (uint256);
    function claim(uint8 kind, address token, uint256 epoch) external returns (uint256);
}

/// TEST ONLY. A contract verifier that can claim and exit in one transaction.
contract TestFeeEpochActor {
    function approve(address token, address spender) external {
        IFeeEpochToken(token).approve(spender, type(uint256).max);
    }

    function stakeAndRegister(address staking, address market, uint256 bond) external {
        IFeeEpochStaking(staking).stake(bond);
        IFeeEpochMarket(market).registerVerifierWithStake(bond);
    }

    function checkIn(address fd) external {
        IFeeEpochDistributor(fd).checkIn();
    }

    function claimThenExit(address fd, address market, address token, uint256 epoch) external {
        IFeeEpochDistributor(fd).claim(0, token, epoch);
        IFeeEpochMarket(market).exitVerifier();
    }
}
