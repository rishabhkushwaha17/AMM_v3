// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.20;

import "../interfaces/ISwapRouter.sol";
import "../interfaces/IUniswapV3Pool.sol";
import "../interfaces/IUniswapV3Factory.sol";
import "../interfaces/IUniswapV3SwapCallback.sol";
import "./PeripheryPayments.sol";
import "../libraries/TickMath.sol";
import "../libraries/SafeCast.sol";

contract SwapRouter is ISwapRouter, IUniswapV3SwapCallback, PeripheryPayments {
    using SafeCast for uint256;

    address public immutable factory;

    struct SwapCallbackData {
        bytes path;
        address payer;
    }

    constructor(address _factory, address _WETH9) PeripheryPayments(_WETH9) {
        factory = _factory;
    }

    function uniswapV3SwapCallback(
        int256 amount0Delta,
        int256 amount1Delta,
        bytes calldata _data
    ) external override {
        require(amount0Delta > 0 || amount1Delta > 0);
        SwapCallbackData memory data = abi.decode(_data, (SwapCallbackData));
        (address tokenIn, address tokenOut, uint24 fee) = decodeFirstPool(data.path);

        IUniswapV3Pool pool = getPool(tokenIn, tokenOut, fee);
        require(msg.sender == address(pool), "Invalid caller");

        // Pay whichever token the pool is owed (the positive delta).
        // For exact-input the path is forward ([tokenIn][fee][tokenOut]) so amount0Delta > 0
        // corresponds to pool.token0(). For exact-output the path is reversed, so we still
        // key off the sign of the delta — not off which token name is "tokenIn" in the path.
        (address tokenToPay, uint256 amountToPay) = amount0Delta > 0
            ? (pool.token0(), uint256(amount0Delta))
            : (pool.token1(), uint256(amount1Delta));

        // For multi-hop exact-output swaps the path contains more than one pool.
        // Instead of paying the caller directly, trigger the upstream swap so that
        // the intermediate pool receives its tokens from the next hop in the chain.
        bool hasMultiplePools = data.path.length > 43;
        if (hasMultiplePools) {
            data.path = skipToken(data.path);
            exactOutputInternal(amountToPay, msg.sender, 0, data);
        } else {
            _pay(tokenToPay, data.payer, msg.sender, amountToPay);
        }
    }

    function exactInputSingle(ExactInputSingleParams calldata params)
        external
        payable
        override
        returns (uint256 amountOut)
    {
        require(block.timestamp <= params.deadline, "Transaction too old");

        amountOut = exactInputInternal(
            params.amountIn,
            params.recipient,
            params.sqrtPriceLimitX96,
            SwapCallbackData({path: abi.encodePacked(params.tokenIn, params.fee, params.tokenOut), payer: msg.sender})
        );

        require(amountOut >= params.amountOutMinimum, "Too little received");
    }

    function exactInput(ExactInputParams calldata params) external payable override returns (uint256 amountOut) {
        require(block.timestamp <= params.deadline, "Transaction too old");

        address payer = msg.sender;
        bytes memory path = params.path;
        uint256 amountIn = params.amountIn;

        while (true) {
            bool hasMultiplePools = path.length >= 43;

            amountIn = exactInputInternal(
                amountIn,
                hasMultiplePools ? address(this) : params.recipient,
                0,
                SwapCallbackData({path: path, payer: payer})
            );

            if (hasMultiplePools) {
                payer = address(this);
                path = skipToken(path);
            } else {
                amountOut = amountIn;
                break;
            }
        }

        require(amountOut >= params.amountOutMinimum, "Too little received");
    }

    function exactOutputSingle(ExactOutputSingleParams calldata params)
        external
        payable
        override
        returns (uint256 amountIn)
    {
        require(block.timestamp <= params.deadline, "Transaction too old");

        amountIn = exactOutputInternal(
            params.amountOut,
            params.recipient,
            params.sqrtPriceLimitX96,
            SwapCallbackData({path: abi.encodePacked(params.tokenOut, params.fee, params.tokenIn), payer: msg.sender})
        );

        require(amountIn <= params.amountInMaximum, "Too much requested");
    }

    function exactOutput(ExactOutputParams calldata params) external payable override returns (uint256 amountIn) {
        require(block.timestamp <= params.deadline, "Transaction too old");

        amountIn = exactOutputInternal(
            params.amountOut,
            params.recipient,
            0,
            SwapCallbackData({path: params.path, payer: msg.sender})
        );

        require(amountIn <= params.amountInMaximum, "Too much requested");
    }

    function exactInputInternal(
        uint256 amountIn,
        address recipient,
        uint160 sqrtPriceLimitX96,
        SwapCallbackData memory data
    ) private returns (uint256 amountOut) {
        (address tokenIn, address tokenOut, uint24 fee) = decodeFirstPool(data.path);

        bool zeroForOne = tokenIn < tokenOut;

        (int256 amount0, int256 amount1) = getPool(tokenIn, tokenOut, fee).swap(
            recipient,
            zeroForOne,
            amountIn.toInt256(),
            sqrtPriceLimitX96 == 0
                ? (zeroForOne ? TickMath.MIN_SQRT_RATIO + 1 : TickMath.MAX_SQRT_RATIO - 1)
                : sqrtPriceLimitX96,
            abi.encode(data)
        );

        return uint256(-(zeroForOne ? amount1 : amount0));
    }

    function exactOutputInternal(
        uint256 amountOut,
        address recipient,
        uint160 sqrtPriceLimitX96,
        SwapCallbackData memory data
    ) private returns (uint256 amountIn) {
        (address tokenOut, address tokenIn, uint24 fee) = decodeFirstPool(data.path);

        bool zeroForOne = tokenIn < tokenOut;

        (int256 amount0Delta, int256 amount1Delta) = getPool(tokenIn, tokenOut, fee).swap(
            recipient,
            zeroForOne,
            -amountOut.toInt256(),
            sqrtPriceLimitX96 == 0
                ? (zeroForOne ? TickMath.MIN_SQRT_RATIO + 1 : TickMath.MAX_SQRT_RATIO - 1)
                : sqrtPriceLimitX96,
            abi.encode(data)
        );

        uint256 amountOutReceived;
        (amountIn, amountOutReceived) = zeroForOne
            ? (uint256(amount0Delta), uint256(-amount1Delta))
            : (uint256(amount1Delta), uint256(-amount0Delta));

        if (sqrtPriceLimitX96 == 0) require(amountOutReceived == amountOut);
    }

    function getPool(
        address tokenA,
        address tokenB,
        uint24 fee
    ) private view returns (IUniswapV3Pool) {
        return IUniswapV3Pool(IUniswapV3Factory(factory).getPool(tokenA, tokenB, fee));
    }

    function decodeFirstPool(bytes memory path)
        internal
        pure
        returns (
            address tokenA,
            address tokenB,
            uint24 fee
        )
    {
        tokenA = toAddress(path, 0);
        fee = toUint24(path, 20);
        tokenB = toAddress(path, 23);
    }

    function skipToken(bytes memory path) internal pure returns (bytes memory) {
        return slice(path, 23, path.length - 23);
    }

    function toAddress(bytes memory _bytes, uint256 _start) internal pure returns (address) {
        require(_bytes.length >= _start + 20, "toAddress_outOfBounds");
        address tempAddress;

        assembly {
            tempAddress := div(mload(add(add(_bytes, 0x20), _start)), 0x1000000000000000000000000)
        }

        return tempAddress;
    }

    function toUint24(bytes memory _bytes, uint256 _start) internal pure returns (uint24) {
        require(_bytes.length >= _start + 3, "toUint24_outOfBounds");
        uint24 tempUint;

        assembly {
            tempUint := mload(add(add(_bytes, 0x3), _start))
        }

        return tempUint;
    }

    function slice(
        bytes memory _bytes,
        uint256 _start,
        uint256 _length
    ) internal pure returns (bytes memory) {
        require(_bytes.length >= _start + _length, "slice_outOfBounds");

        bytes memory tempBytes;

        assembly {
            tempBytes := mload(0x40)
            let lengthmod := and(_length, 31)

            let mc := add(add(tempBytes, lengthmod), mul(0x20, iszero(lengthmod)))
            let end := add(mc, _length)

            for {
                let cc := add(add(add(_bytes, lengthmod), mul(0x20, iszero(lengthmod))), _start)
            } lt(mc, end) {
                mc := add(mc, 0x20)
                cc := add(cc, 0x20)
            } {
                mstore(mc, mload(cc))
            }

            mstore(tempBytes, _length)
            mstore(0x40, and(add(mc, 31), not(31)))
        }

        return tempBytes;
    }
}
