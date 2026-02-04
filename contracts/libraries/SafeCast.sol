// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.20;

/// @title Safe casting methods
library SafeCast {
    error ToUint160Overflow();
    error ToInt128Overflow();
    error ToInt256Overflow();

    function toUint160(uint256 y) internal pure returns (uint160 z) {
        if ((z = uint160(y)) != y) revert ToUint160Overflow();
    }

    function toInt128(int256 y) internal pure returns (int128 z) {
        if ((z = int128(y)) != y) revert ToInt128Overflow();
    }

    function toInt256(uint256 y) internal pure returns (int256 z) {
        if (y > uint256(type(int256).max)) revert ToInt256Overflow();
        z = int256(y);
    }
}
