/**
 * interact-amoy.mjs
 * =================
 * Interaction script for Polygon Amoy testnet.
 * Connects to the recently deployed AMM contracts using deployments/amoy-latest.json.
 *
 * Showcases:
 *   1. Token Faucet: How to mint more demo tokens.
 *   2. Pool State: Reading price/tick from slot0.
 *   3. Position NFT: Reading the fully on-chain SVG metadata.
 *   4. Swap: Executing a trade via SwapRouter.
 *
 * Usage:
 *   node scripts/interact-amoy.mjs
 */

import fs from "fs";
import path from "path";
import { ethers } from "ethers";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ─── Colour helpers ───────────────────────────────────────────────────────────
const c = {
    reset: "\x1b[0m", bold: "\x1b[1m", green: "\x1b[32m",
    blue: "\x1b[34m", yellow: "\x1b[33m", cyan: "\x1b[36m", gray: "\x1b[90m",
};
const log = (msg, col = c.reset) => console.log(`${col}${msg}${c.reset}`);
const ok = (msg) => log(`  ✅ ${msg}`, c.green);
const info = (msg) => log(`  ℹ  ${msg}`, c.blue);
const step = (n, msg) => log(`\n━━━ [${n}] ${msg} `, c.cyan + c.bold);
const warn = (msg) => log(`  ⚠  ${msg}`, c.yellow);
const sep = () => log("─".repeat(68), c.gray);

// ─── Load .env ───────────────────────────────────────────────────────────────
function loadEnv() {
    const envPath = path.join(__dirname, "..", ".env");
    if (!fs.existsSync(envPath)) return;
    const lines = fs.readFileSync(envPath, "utf8").split("\n");
    for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const [key, ...valueParts] = trimmed.split("=");
        if (key && valueParts.length) {
            process.env[key.trim()] = valueParts.join("=").trim();
        }
    }
}

// ─── Load Artifacts ──────────────────────────────────────────────────────────
function loadArtifact(relPath) {
    const full = path.join(__dirname, "..", "artifacts", "contracts", relPath);
    return JSON.parse(fs.readFileSync(full, "utf8"));
}

function fullRangeTicks(tickSpacing) {
    const MIN = -887272;
    const MAX = 887272;
    const lower = Math.trunc(MIN / tickSpacing) * tickSpacing;
    const upper = Math.trunc(MAX / tickSpacing) * tickSpacing;
    return { tickLower: lower, tickUpper: upper };
}

async function main() {
    log("\n🕹️ AMM v3 — Interaction Script\n", c.bold + c.cyan);

    loadEnv();
    const rpcUrl = process.env.AMOY_RPC_URL;
    const privKey = process.env.DEPLOYER_PRIVATE_KEY || process.env.PRIVATE_KEY;

    if (!rpcUrl || rpcUrl.includes("YOUR_")) throw new Error("Missing AMOY_RPC_URL in .env");
    if (!privKey || privKey.includes("YOUR_")) throw new Error("Missing PRIVATE_KEY in .env");

    // Load deployment config
    const deploymentsPath = path.join(__dirname, "..", "deployments", "amoy-latest.json");
    if (!fs.existsSync(deploymentsPath)) {
        throw new Error(`Deployment file not found at: ${deploymentsPath}\nPlease run deploy-amoy.mjs first.`);
    }
    const config = JSON.parse(fs.readFileSync(deploymentsPath, "utf8"));
    info(`Loaded deployment config from: ${config.deployedAt}`);

    // Setup Provider & Signer
    const provider = new ethers.JsonRpcProvider(rpcUrl);
    const signer = new ethers.Wallet(privKey, provider);
    const address = await signer.getAddress();
    
    // Setup overrides like deployment script
    const feeData = await provider.getFeeData();
    const overrides = {};
    if (feeData.maxFeePerGas != null && feeData.maxPriorityFeePerGas != null) {
        overrides.maxPriorityFeePerGas = (feeData.maxPriorityFeePerGas * 120n) / 100n;
        overrides.maxFeePerGas = (feeData.maxFeePerGas * 120n) / 100n;
    }

    // Load ABIs
    const ERC20Art = loadArtifact("test/TestERC20.sol/TestERC20.json");
    const PoolArt = loadArtifact("core/UniswapV3Pool.sol/UniswapV3Pool.json");
    const RouterArt = loadArtifact("periphery/SwapRouter.sol/SwapRouter.json");
    const NPMArt = loadArtifact("periphery/NonfungiblePositionManager.sol/NonfungiblePositionManager.json");

    // Connect to deployed contracts
    const dWETH = new ethers.Contract(config.tokens.dWETH.address, ERC20Art.abi, signer);
    const dUSDC = new ethers.Contract(config.tokens.dUSDC.address, ERC20Art.abi, signer);
    const poolWethUsdc = new ethers.Contract(config.pools["dWETH/dUSDC"].address, PoolArt.abi, signer);
    const swapRouter = new ethers.Contract(config.contracts.SwapRouter, RouterArt.abi, signer);
    const npm = new ethers.Contract(config.contracts.NonfungiblePositionManager, NPMArt.abi, signer);

    step("1", "Check Pool State (dWETH / dUSDC)");
    sep();
    const slot0 = await poolWethUsdc.slot0();
    ok(`Current SqrtPriceX96 : ${slot0.sqrtPriceX96.toString()}`);
    ok(`Current Tick         : ${slot0.tick.toString()}`);

    
    step("2", "Test Faucet (Minting generic tokens)");
    sep();
    log(`  Minting 10 dWETH to ${address}...`, c.gray);
    const mintAmount = ethers.parseUnits("10", config.tokens.dWETH.decimals);
    const mintTx = await dWETH.mint(address, mintAmount, overrides);
    await mintTx.wait();
    ok("Successfully minted 10 dWETH!");
    
    const dWethBal = await dWETH.balanceOf(address);
    info(`New dWETH Balance: ${ethers.formatUnits(dWethBal, 18)}`);


    step("3", "Mint an entirely new NFT Position (Adding Liquidity)");
    sep();
    log("  Preparing 1 dWETH and 3000 dUSDC into NonfungiblePositionManager...", c.gray);
    
    // Make sure we have the tokens. We just minted them so we do.
    const usdcMintAmt = ethers.parseUnits("3000", config.tokens.dUSDC.decimals);
    await (await dUSDC.mint(address, usdcMintAmt, overrides)).wait();

    // Determine correct token ordering since AMM requires token0 to be the lower address 
    let token0, token1, amount0, amount1;
    if (config.tokens.dWETH.address.toLowerCase() < config.tokens.dUSDC.address.toLowerCase()) {
        token0 = config.tokens.dWETH.address;
        token1 = config.tokens.dUSDC.address;
        amount0 = ethers.parseUnits("1", config.tokens.dWETH.decimals);
        amount1 = ethers.parseUnits("3000", config.tokens.dUSDC.decimals);
    } else {
        token0 = config.tokens.dUSDC.address;
        token1 = config.tokens.dWETH.address;
        amount0 = ethers.parseUnits("3000", config.tokens.dUSDC.decimals);
        amount1 = ethers.parseUnits("1", config.tokens.dWETH.decimals);
    }

    await (await dWETH.approve(config.contracts.NonfungiblePositionManager, ethers.MaxUint256, overrides)).wait();
    await (await dUSDC.approve(config.contracts.NonfungiblePositionManager, ethers.MaxUint256, overrides)).wait();

    const spacing = Number(await poolWethUsdc.tickSpacing());
    const { tickLower, tickUpper } = fullRangeTicks(spacing);

    const mintParams = {
        token0,
        token1,
        fee: config.pools["dWETH/dUSDC"].fee,
        tickLower,
        tickUpper,
        amount0Desired: amount0,
        amount1Desired: amount1,
        amount0Min: 0n,
        amount1Min: 0n,
        recipient: address,
        deadline: Math.floor(Date.now() / 1000) + 3600
    };

    log(`  Executing mint...`, c.gray);
    const liqMintTx = await npm.mint(mintParams, overrides);
    const receipt = await liqMintTx.wait();

    // Try parsing the IncreaseLiquidity event to extract ID
    const eventTopic = ethers.id("IncreaseLiquidity(uint256,uint128,uint256,uint256)");
    const logEntry = receipt.logs.find(l => l.topics[0] === eventTopic);
    let mintedId = "1";
    if (logEntry) {
        mintedId = BigInt(logEntry.topics[1]).toString();
    }
    ok(`Successfully minted NFT Position! Token ID: ${mintedId}`);

    
    step("4", "Get Fully On-Chain NFT SVG Metadata");
    sep();
    try {
        const tokenURI = await npm.tokenURI(mintedId);
        ok(`Successfully fetched tokenURI for newly minted NFT ID ${mintedId}!`);
        log("\n──────────────────────────────────────────────────────────────────", c.gray);
        // Truncate it for display so it doesn't flood the console
        log(tokenURI.substring(0, 300) + "...\n(...TRUNCATED...)\n", c.yellow);
        log("──────────────────────────────────────────────────────────────────\n", c.gray);
        info("Copy and decode the base64 above to see the fully on-chain SVG graphic.");
    } catch (e) {
        warn(`Could not fetch tokenURI. Was it minted? Error: ${e.message}`);
    }


    step("5", "Execute Swap (0.001 dWETH -> dUSDC)");
    sep();
    log("  Approving SwapRouter...", c.gray);
    const swapAmt = ethers.parseUnits("0.001", 18);
    await (await dWETH.approve(config.contracts.SwapRouter, swapAmt, overrides)).wait();
    
    log("  Swapping on SwapRouter...", c.gray);
    const swapParams = {
        tokenIn: config.tokens.dWETH.address,
        tokenOut: config.tokens.dUSDC.address,
        fee: config.pools["dWETH/dUSDC"].fee,
        recipient: address,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        amountIn: swapAmt,
        amountOutMinimum: 0n,
        sqrtPriceLimitX96: 0,
    };
    
    // Check USDC balance before
    const usdcBefore = await dUSDC.balanceOf(address);
    
    // Swap
    const swapTx = await swapRouter.exactInputSingle(swapParams, overrides);
    await swapTx.wait();
    
    // Check USDC balance after
    const usdcAfter = await dUSDC.balanceOf(address);
    const received = usdcAfter - usdcBefore;
    
    ok(`Swap successful! Received: ${ethers.formatUnits(received, 6)} dUSDC`);

    log("\n🎉 Script Execution Complete!", c.bold + c.green);
}

main().catch((err) => {
    console.error("❌ Interaction failed:");
    console.error(err);
    process.exit(1);
});
