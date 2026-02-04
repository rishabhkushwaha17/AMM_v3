// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.20;

import "./FullMath.sol";
import "./SafeCast.sol";

/// @title Functions based on Q64.96 sqrt price and liquidity
library SqrtPriceMath {
    using SafeCast for uint256;

    error PriceZero();
    error LiquidityZero();
    error InvalidInput();

    function getNextSqrtPriceFromInput(
        uint160 sqrtPX96,
        uint128 liquidity,
        uint256 amountIn,
        bool zeroForOne
    ) internal pure returns (uint160 sqrtQX96) {
        if (sqrtPX96 == 0) revert PriceZero();
        if (liquidity == 0) revert LiquidityZero();

        return
            zeroForOne
                ? getNextSqrtPriceFromAmount0RoundingUp(sqrtPX96, liquidity, amountIn, true)
                : getNextSqrtPriceFromAmount1RoundingDown(sqrtPX96, liquidity, amountIn, true);
    }

    function getNextSqrtPriceFromOutput(
        uint160 sqrtPX96,
        uint128 liquidity,
        uint256 amountOut,
        bool zeroForOne
    ) internal pure returns (uint160 sqrtQX96) {
        if (sqrtPX96 == 0) revert PriceZero();
        if (liquidity == 0) revert LiquidityZero();

        return
            zeroForOne
                ? getNextSqrtPriceFromAmount1RoundingDown(sqrtPX96, liquidity, amountOut, false)
                : getNextSqrtPriceFromAmount0RoundingUp(sqrtPX96, liquidity, amountOut, false);
    }

    function getNextSqrtPriceFromAmount0RoundingUp(
        uint160 sqrtPX96,
        uint128 liquidity,
        uint256 amount,
        bool add
    ) internal pure returns (uint160) {
        if (amount == 0) return sqrtPX96;
        uint256 numerator1 = uint256(liquidity) << 96;

        if (add) {
            unchecked {
                uint256 product = amount * sqrtPX96;
                if (product / amount == sqrtPX96) {
                    uint256 denominator = numerator1 + product;
                    if (denominator >= numerator1) {
                        return uint160(FullMath.mulDivRoundingUp(numerator1, sqrtPX96, denominator));
                    }
                }
            }
            return uint160(FullMath.mulDivRoundingUp(numerator1, 1, (numerator1 / sqrtPX96) + amount));
        } else {
            unchecked {
                uint256 product = amount * sqrtPX96;
                if (product / amount != sqrtPX96 || numerator1 <= product) revert InvalidInput();
                uint256 denominator = numerator1 - product;
                return uint160(FullMath.mulDivRoundingUp(numerator1, sqrtPX96, denominator));
            }
        }
    }

    function getNextSqrtPriceFromAmount1RoundingDown(
        uint160 sqrtPX96,
        uint128 liquidity,
        uint256 amount,
        bool add
    ) internal pure returns (uint160) {
        if (add) {
            uint256 quotient = (amount <= type(uint160).max)
                ? (amount << 96) / liquidity
                : FullMath.mulDiv(amount, 0x1000000000000000000000000, liquidity);

            return (uint256(sqrtPX96) + quotient).toUint160();
        } else {
            uint256 quotient = (amount <= type(uint160).max)
                ? FullMath.mulDivRoundingUp(amount, 0x1000000000000000000000000, liquidity)
                : FullMath.mulDivRoundingUp(amount, 0x1000000000000000000000000, liquidity);

            if (sqrtPX96 <= quotient) revert InvalidInput();
            return uint160(sqrtPX96 - quotient);
        }
    }

    function getAmount0Delta(
        uint160 sqrtRatioAX96,
        uint160 sqrtRatioBX96,
        uint128 liquidity,
        bool roundUp
    ) internal pure returns (uint256 amount0) {
        if (sqrtRatioAX96 > sqrtRatioBX96) (sqrtRatioAX96, sqrtRatioBX96) = (sqrtRatioBX96, sqrtRatioAX96);

        uint256 numerator1 = uint256(liquidity) << 96;
        uint256 numerator2 = sqrtRatioBX96 - sqrtRatioAX96;

        if (sqrtRatioAX96 == 0) revert PriceZero();

        return
            roundUp
                ? FullMath.mulDivRoundingUp(FullMath.mulDivRoundingUp(numerator1, numerator2, sqrtRatioBX96), 1, sqrtRatioAX96)
                : FullMath.mulDiv(numerator1, numerator2, sqrtRatioBX96) / sqrtRatioAX96;
    }

    function getAmount1Delta(
        uint160 sqrtRatioAX96,
        uint160 sqrtRatioBX96,
        uint128 liquidity,
        bool roundUp
    ) internal pure returns (uint256 amount1) {
        if (sqrtRatioAX96 > sqrtRatioBX96) (sqrtRatioAX96, sqrtRatioBX96) = (sqrtRatioBX96, sqrtRatioAX96);

        return
            roundUp
                ? FullMath.mulDivRoundingUp(liquidity, sqrtRatioBX96 - sqrtRatioAX96, 0x1000000000000000000000000)
                : FullMath.mulDiv(liquidity, sqrtRatioBX96 - sqrtRatioAX96, 0x1000000000000000000000000);
    }

    // Signed versions for liquidityDelta (int128)
    function getAmount0Delta(
        uint160 sqrtRatioAX96,
        uint160 sqrtRatioBX96,
        int128 liquidityDelta
    ) internal pure returns (uint256) {
        return liquidityDelta < 0
            ? getAmount0Delta(sqrtRatioAX96, sqrtRatioBX96, uint128(-liquidityDelta), false)
            : getAmount0Delta(sqrtRatioAX96, sqrtRatioBX96, uint128(liquidityDelta), true);
    }

    function getAmount1Delta(
        uint160 sqrtRatioAX96,
        uint160 sqrtRatioBX96,
        int128 liquidityDelta
    ) internal pure returns (uint256) {
        return liquidityDelta < 0
            ? getAmount1Delta(sqrtRatioAX96, sqrtRatioBX96, uint128(-liquidityDelta), false)
            : getAmount1Delta(sqrtRatioAX96, sqrtRatioBX96, uint128(liquidityDelta), true);
    }
}
