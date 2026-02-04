// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
}

interface IUniswapV3Pool {
    function mint(
        address recipient,
        int24 tickLower,
        int24 tickUpper,
        uint128 amount,
        bytes calldata data
    ) external returns (uint256 amount0, uint256 amount1);
}

/// @title Liquidity Helper
/// @notice Helper contract to add liquidity to Uniswap V3 pools
/// @dev Implements the mint callback to transfer tokens
contract LiquidityHelper {
    struct MintCallbackData {
        address payer;
        address token0;
        address token1;
    }

    /// @notice Add liquidity to a pool
    /// @param pool The pool address
    /// @param token0 The first token address
    /// @param token1 The second token address
    /// @param recipient Who receives the liquidity
    /// @param tickLower The lower tick boundary
    /// @param tickUpper The upper tick boundary
    /// @param liquidity The amount of liquidity to add
    /// @return amount0 The amount of token0 that was paid
    /// @return amount1 The amount of token1 that was paid
    function addLiquidity(
        address pool,
        address token0,
        address token1,
        address recipient,
        int24 tickLower,
        int24 tickUpper,
        uint128 liquidity
    ) external returns (uint256 amount0, uint256 amount1) {
        (amount0, amount1) = IUniswapV3Pool(pool).mint(
            recipient,
            tickLower,
            tickUpper,
            liquidity,
            abi.encode(MintCallbackData({
                payer: msg.sender,
                token0: token0,
                token1: token1
            }))
        );
    }

    /// @notice Called by the pool to collect payment for liquidity
    /// @param amount0Owed The amount of token0 owed
    /// @param amount1Owed The amount of token1 owed
    /// @param data Encoded data containing payer and token addresses
    function uniswapV3MintCallback(
        uint256 amount0Owed,
        uint256 amount1Owed,
        bytes calldata data
    ) external {
        MintCallbackData memory decoded = abi.decode(data, (MintCallbackData));

        if (amount0Owed > 0) {
            IERC20(decoded.token0).transferFrom(decoded.payer, msg.sender, amount0Owed);
        }
        if (amount1Owed > 0) {
            IERC20(decoded.token1).transferFrom(decoded.payer, msg.sender, amount1Owed);
        }
    }
}
