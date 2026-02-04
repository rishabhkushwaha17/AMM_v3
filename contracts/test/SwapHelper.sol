// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

interface IERC20 {
    function transferFrom(address from, address to, uint256 amount) external returns (bool);
    function transfer(address to, uint256 amount) external returns (bool);
    function balanceOf(address account) external view returns (uint256);
}

interface IUniswapV3Pool {
    function swap(
        address recipient,
        bool zeroForOne,
        int256 amountSpecified,
        uint160 sqrtPriceLimitX96,
        bytes calldata data
    ) external returns (int256 amount0, int256 amount1);
    
    function token0() external view returns (address);
    function token1() external view returns (address);
}

/// @title Swap Helper
/// @notice Helper contract to execute swaps on Uniswap V3 pools
/// @dev Implements the swap callback to transfer tokens
contract SwapHelper {
    struct SwapCallbackData {
        address tokenIn;
        address tokenOut;
        address payer;
    }

    /// @notice Execute a swap on a pool
    /// @param pool The pool address
    /// @param zeroForOne Whether swapping token0 for token1
    /// @param amountSpecified The amount to swap (exact input)
    /// @param sqrtPriceLimitX96 The price limit
    /// @return amount0 The delta of token0
    /// @return amount1 The delta of token1
    function executeSwap(
        address pool,
        bool zeroForOne,
        int256 amountSpecified,
        uint160 sqrtPriceLimitX96
    ) external returns (int256 amount0, int256 amount1) {
        address token0 = IUniswapV3Pool(pool).token0();
        address token1 = IUniswapV3Pool(pool).token1();
        
        (amount0, amount1) = IUniswapV3Pool(pool).swap(
            msg.sender,
            zeroForOne,
            amountSpecified,
            sqrtPriceLimitX96,
            abi.encode(SwapCallbackData({
                tokenIn: zeroForOne ? token0 : token1,
                tokenOut: zeroForOne ? token1 : token0,
                payer: msg.sender
            }))
        );
    }

    /// @notice Called by the pool to collect payment for swap
    /// @param amount0Delta The delta of token0
    /// @param amount1Delta The delta of token1
    /// @param data Encoded callback data
    function uniswapV3SwapCallback(
        int256 amount0Delta,
        int256 amount1Delta,
        bytes calldata data
    ) external {
        require(amount0Delta > 0 || amount1Delta > 0, "Invalid swap");
        
        SwapCallbackData memory decoded = abi.decode(data, (SwapCallbackData));

        // Transfer the amount owed to the pool (the positive delta)
        if (amount0Delta > 0) {
            IERC20(decoded.tokenIn).transferFrom(decoded.payer, msg.sender, uint256(amount0Delta));
        } else if (amount1Delta > 0) {
            IERC20(decoded.tokenIn).transferFrom(decoded.payer, msg.sender, uint256(amount1Delta));
        }
    }
}
