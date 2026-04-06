// SPDX-License-Identifier: GPL-2.0-or-later
pragma solidity ^0.8.20;

import "../libraries/Base64.sol";
import "../libraries/Strings.sol";
import "../periphery/NonfungiblePositionManager.sol";

interface IERC20Metadata {
    function symbol() external view returns (string memory);
}

contract NonfungibleTokenPositionDescriptor {
    using Strings for uint256;
    using Strings for int256;

    function tokenURI(NonfungiblePositionManager positionManager, uint256 tokenId) external view returns (string memory) {
        // 1. Fetch position details
        (
            , // nonce
            , // operator
            address token0,
            address token1,
            uint24 fee,
            int24 tickLower,
            int24 tickUpper,
            uint128 liquidity,
            , // feeGrowthInside0LastX128
            , // feeGrowthInside1LastX128
            , // tokensOwed0
            // tokensOwed1
        ) = positionManager.positions(tokenId);

        string memory symbol0 = IERC20Metadata(token0).symbol();
        string memory symbol1 = IERC20Metadata(token1).symbol();

        // 2. Generate SVG image
        string memory svgImage = generateSVGImage(tokenId, symbol0, symbol1, fee, tickLower, tickUpper, liquidity);
        string memory base64Image = Base64.encode(bytes(svgImage));
        string memory imageURI = string(abi.encodePacked("data:image/svg+xml;base64,", base64Image));

        // 3. Generate JSON Metadata
        string memory name = string(abi.encodePacked("Uniswap V3 Position NFT - ", symbol0, "/", symbol1, " - ", uint256(fee).toString()));
        string memory description = "This NFT represents a liquidity position in a Uniswap V3 style AMM.";
        
        string memory json = string(
            abi.encodePacked(
                '{"name": "', name, '", "description": "', description, '", "image": "', imageURI, '"}'
            )
        );

        string memory base64Json = Base64.encode(bytes(json));
        return string(abi.encodePacked("data:application/json;base64,", base64Json));
    }

    function generateSVGImage(
        uint256 tokenId,
        string memory symbol0,
        string memory symbol1,
        uint24 fee,
        int24 tickLower,
        int24 tickUpper,
        uint128 liquidity
    ) internal pure returns (string memory) {
        string memory svgBody = string(abi.encodePacked(
            '<svg width="290" height="500" viewBox="0 0 290 500" xmlns="http://www.w3.org/2000/svg">',
            '<defs>',
            '<linearGradient id="grad" x1="0%" y1="0%" x2="100%" y2="100%">',
            '<stop offset="0%" style="stop-color:rgb(255,0,128);stop-opacity:1" />',
            '<stop offset="100%" style="stop-color:rgb(0,128,255);stop-opacity:1" />',
            '</linearGradient>',
            '</defs>',
            '<rect width="290" height="500" rx="15" fill="url(#grad)" />',
            '<rect x="20" y="20" width="250" height="460" rx="10" fill="rgba(0,0,0,0.6)" />',
            '<text x="35" y="60" fill="white" font-family="sans-serif" font-size="20">Uniswap V3 LP</text>',
            '<text x="35" y="100" fill="white" font-family="sans-serif" font-size="24" font-weight="bold">', symbol0, ' / ', symbol1, '</text>',
            '<text x="35" y="130" fill="white" font-family="sans-serif" font-size="16">Fee: ', uint256(fee).toString(), '</text>',
            '<text x="35" y="180" fill="white" font-family="sans-serif" font-size="14">ID: #', tokenId.toString(), '</text>',
            '<text x="35" y="210" fill="white" font-family="sans-serif" font-size="14">Min Tick: ', int256(tickLower).toString(), '</text>',
            '<text x="35" y="240" fill="white" font-family="sans-serif" font-size="14">Max Tick: ', int256(tickUpper).toString(), '</text>',
            '<text x="35" y="270" fill="white" font-family="sans-serif" font-size="14">Liquidity: ', uint256(liquidity).toString(), '</text>',
            '</svg>'
        ));

        return svgBody;
    }
}
