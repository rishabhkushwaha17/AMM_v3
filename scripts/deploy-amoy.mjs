/**
 * deploy-amoy.mjs
 * ================
 * Full deployment script for Polygon Amoy testnet.
 * Deploys:
 *   - All protocol contracts (WETH9, Factory, SwapRouter, NonfungibleTokenPositionDescriptor, NonfungiblePositionManager)
 *   - 6 demo tokens (USDC, WETH, WBTC, DAI, MATIC, LINK)
 *   - 5 demo liquidity pools (+ LINK/USDC)
 *   - Adds initial liquidity to each pool so they're ready to demo
 * 
 * Usage:
 *   node scripts/deploy-amoy.mjs
 *
 * Optional: SEED_LIQUIDITY — uint128 per pool (default 1e9). Deployer gets large demo mints so small L + swaps succeed.
 *
 * Prerequisites:
 *   - .env file with AMOY_RPC_URL and DEPLOYER_PRIVATE_KEY
 *   - Wallet funded with Amoy MATIC (faucet: https://faucet.polygon.technology)
 *   - Contracts compiled: npm run compile
 */

import fs from "fs";
import path from "path";
import { ethers } from "ethers";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ─── Load .env manually (no dotenv dependency needed) ────────────────────────
function loadEnv() {
    const envPath = path.join(__dirname, "..", ".env");
    if (!fs.existsSync(envPath)) {
        console.error("❌ .env file not found. Copy .env.example to .env and fill in your values.");
        process.exit(1);
    }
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

loadEnv();

// Avoid accidental double-run in the same Node process (duplicate logs / overlapping txs)
if (globalThis.__AMM_DEPLOY_AMOY_RUNNING__) {
    console.error("❌ deploy-amoy.mjs is already executing in this process.");
    process.exit(1);
}
globalThis.__AMM_DEPLOY_AMOY_RUNNING__ = true;

/** Small full-range seed per pool; large deployer mints keep the happy path safe. */
const DEFAULT_SEED_LIQUIDITY = 1_000_000_000n; // 1e9

// ─── Colour helpers ───────────────────────────────────────────────────────────
const c = {
    reset: "\x1b[0m",
    bold:  "\x1b[1m",
    green: "\x1b[32m",
    blue:  "\x1b[34m",
    yellow:"\x1b[33m",
    cyan:  "\x1b[36m",
    red:   "\x1b[31m",
    gray:  "\x1b[90m",
};
const log  = (msg, col = c.reset) => console.log(`${col}${msg}${c.reset}`);
const ok   = (msg) => log(`  ✅ ${msg}`, c.green);
const info = (msg) => log(`  ℹ  ${msg}`, c.blue);
const step = (n, msg) => log(`\n━━━ STEP ${n}: ${msg} `, c.cyan + c.bold);
const warn = (msg) => log(`  ⚠  ${msg}`, c.yellow);
const sep  = () => log("─".repeat(68), c.gray);

// ─── Helper: load artifact ABI + bytecode ────────────────────────────────────
function loadArtifact(relPath) {
    const full = path.join(__dirname, "..", "artifacts", "contracts", relPath);
    if (!fs.existsSync(full)) {
        console.error(`❌ Artifact not found: ${full}`);
        console.error("   Run  npm run compile  first.");
        process.exit(1);
    }
    return JSON.parse(fs.readFileSync(full, "utf8"));
}

// ─── Helper: deploy a contract with retry ────────────────────────────────────
async function deploy(name, artifact, signer, args = [], overrides = {}) {
    const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer);
    log(`  Deploying ${name}...`, c.yellow);
    const contract = await factory.deploy(...args, overrides);
    await contract.waitForDeployment();
    const address = await contract.getAddress();
    ok(`${name} → ${address}`);
    return { contract, address };
}

/** Integer square root (bigint). */
function sqrtBigInt(n) {
    if (n < 0n) throw new Error("sqrt negative");
    if (n < 2n) return n;
    let x = n;
    let y = (x + 1n) / 2n;
    while (y < x) {
        x = y;
        y = (n / x + x) / 2n;
    }
    return x;
}

/**
 * Uniswap V3: sqrtPriceX96 = floor(sqrt(amount1 / amount0) * 2^96) = floor(sqrt((amount1 * 2^192) / amount0)).
 * amount0, amount1 are positive integers (e.g. 10^dec0 and price * 10^dec1).
 */
function encodeSqrtRatioX96(amount1, amount0) {
    if (amount0 <= 0n || amount1 <= 0n) throw new Error("encodeSqrtRatioX96: amounts must be positive");
    return sqrtBigInt((amount1 << 192n) / amount0);
}

// ─── Tick nearest multiple of tickSpacing ────────────────────────────────────
function nearestTick(tick, spacing) {
    return Math.round(tick / spacing) * spacing;
}

/** Full-range ticks aligned to pool tickSpacing (Uniswap TickMath ±887272). */
function fullRangeTicks(tickSpacing) {
    const MIN = -887272;
    const MAX = 887272;
    const lower = Math.trunc(MIN / tickSpacing) * tickSpacing;
    const upper = Math.trunc(MAX / tickSpacing) * tickSpacing;
    return { tickLower: lower, tickUpper: upper };
}

// ─── Main deployment ─────────────────────────────────────────────────────────
async function main() {
    log("\n🚀 AMM v3 — Polygon Amoy Hackathon Deployment\n", c.bold + c.cyan);

    // ── Provider & signer ──────────────────────────────────────────────────
    const rpcUrl = process.env.AMOY_RPC_URL;
    const privKey = process.env.DEPLOYER_PRIVATE_KEY || process.env.PRIVATE_KEY;

    if (!rpcUrl || rpcUrl.includes("YOUR_")) {
        console.error("❌ AMOY_RPC_URL not set in .env");
        process.exit(1);
    }
    if (!privKey || privKey.includes("YOUR_")) {
        console.error("❌ DEPLOYER_PRIVATE_KEY or PRIVATE_KEY not set in .env");
        process.exit(1);
    }

    const provider = new ethers.JsonRpcProvider(rpcUrl);
    const network  = await provider.getNetwork();
    const signer   = new ethers.Wallet(privKey, provider);
    const deployer = await signer.getAddress();
    const balance  = await provider.getBalance(deployer);

    info(`Network   : ${network.name} (chainId: ${network.chainId})`);
    info(`Deployer  : ${deployer}`);
    info(`MATIC bal : ${ethers.formatEther(balance)} MATIC`);

    if (balance < ethers.parseEther("0.1")) {
        warn("Low MATIC balance. Get testnet MATIC: https://faucet.polygon.technology");
    }

    // ── Load artifacts ─────────────────────────────────────────────────────
    const WETH9Art  = loadArtifact("test/WETH9.sol/WETH9.json");
    const FactArt   = loadArtifact("core/UniswapV3Factory.sol/UniswapV3Factory.json");
    const RouterArt = loadArtifact("periphery/SwapRouter.sol/SwapRouter.json");
    const DescArt   = loadArtifact("periphery/NonfungibleTokenPositionDescriptor.sol/NonfungibleTokenPositionDescriptor.json");
    const NPMArt    = loadArtifact("periphery/NonfungiblePositionManager.sol/NonfungiblePositionManager.json");
    const ERC20Art  = loadArtifact("test/TestERC20.sol/TestERC20.json");
    const PoolArt   = loadArtifact("core/UniswapV3Pool.sol/UniswapV3Pool.json");
    const LiqArt    = loadArtifact("test/LiquidityHelper.sol/LiquidityHelper.json");

    // Amoy: prefer EIP-1559; fall back to legacy gasPrice
    const feeData = await provider.getFeeData();
    const overrides = {};
    if (feeData.maxFeePerGas != null && feeData.maxPriorityFeePerGas != null) {
        overrides.maxPriorityFeePerGas = (feeData.maxPriorityFeePerGas * 120n) / 100n;
        overrides.maxFeePerGas = (feeData.maxFeePerGas * 120n) / 100n;
    } else if (feeData.gasPrice != null) {
        overrides.gasPrice = (feeData.gasPrice * 120n) / 100n;
    } else {
        overrides.gasPrice = ethers.parseUnits("35", "gwei");
    }

    // ── STEP 1: Protocol Contracts ─────────────────────────────────────────
    step(1, "Deploying Protocol Contracts");
    sep();

    const { address: weth9Address }  = await deploy("WETH9",              WETH9Art,  signer, [], overrides);
    const { address: factoryAddress }= await deploy("UniswapV3Factory",   FactArt,   signer, [], overrides);
    const { address: routerAddress } = await deploy("SwapRouter",         RouterArt, signer, [factoryAddress, weth9Address], overrides);
    const { address: descAddress }   = await deploy("PositionDescriptor", DescArt,   signer, [], overrides);
    const { address: npmAddress }    = await deploy("NonfungiblePositionManager", NPMArt, signer, [factoryAddress, weth9Address, descAddress], overrides);
    const { address: liqHelperAddr } = await deploy("LiquidityHelper",    LiqArt,    signer, [], overrides);

    // ── STEP 2: Demo Tokens ────────────────────────────────────────────────
    step(2, "Deploying Demo Tokens");
    sep();
    log("  Deploying 6 demo tokens for hackathon showcase...\n", c.yellow);

    /*
     * Token config: [name, symbol, decimals, initialMintAmount]
     * The deployer wallet gets the full initial supply minted.
     * Additional faucet minting is available via token.mint(address, amount).
     */
    const TOKEN_CONFIG = [
        { name: "Demo USD Coin",       symbol: "dUSDC",  decimals: 6,  mintM: 500_000_000 },
        { name: "Demo Wrapped Ether",  symbol: "dWETH",  decimals: 18, mintM: 5_000_000 },
        { name: "Demo Wrapped Bitcoin",symbol: "dWBTC",  decimals: 8,  mintM: 50_000_000 },
        { name: "Demo Dai Stablecoin", symbol: "dDAI",   decimals: 18, mintM: 500_000_000 },
        { name: "Demo Matic Token",    symbol: "dMATIC", decimals: 18, mintM: 100_000_000 },
        { name: "Demo Chainlink",      symbol: "dLINK",  decimals: 18, mintM: 50_000_000 },
    ];

    const tokens = {};
    for (const cfg of TOKEN_CONFIG) {
        const { contract, address } = await deploy(
            `${cfg.symbol}`,
            ERC20Art,
            signer,
            [cfg.name, cfg.symbol, cfg.decimals],
            overrides
        );

        // Mint the initial large supply to the deployer
        const mintAmount = ethers.parseUnits(cfg.mintM.toString(), cfg.decimals);
        const mintTx = await contract.mint(deployer, mintAmount, overrides);
        await mintTx.wait();
        info(`Minted ${cfg.mintM.toLocaleString()} ${cfg.symbol} to deployer`);

        tokens[cfg.symbol] = { address, decimals: cfg.decimals, contract };
    }

    // ── STEP 3: Create & Initialize Pools ─────────────────────────────────
    step(3, "Creating & Initializing Liquidity Pools");
    sep();

    const factory = new ethers.Contract(factoryAddress, FactArt.abi, signer);

    /*
     * Pool config: [tokenA symbol, tokenB symbol, fee, price (tokenB per tokenA)]
     * Price means: how many of tokenB do you get for 1 tokenA?
     *   dWETH/dUSDC @ 0.3%  → 1 WETH ≈ 3000 USDC
     *   dWBTC/dUSDC @ 0.3%  → 1 WBTC ≈ 65000 USDC
     *   dDAI/dUSDC  @ 0.05% → 1 DAI  ≈ 1 USDC (stable pair)
     *   dWETH/dMATIC@ 0.3%  → 1 WETH ≈ 4000 MATIC
     *   dLINK/dUSDC @ 1%    → 1 LINK ≈ 15 USDC
     */
    const POOL_CONFIG = [
        { a: "dWETH",  b: "dUSDC",  fee: 3000,  priceAinB: 3000,  tickSpacing: 60  },
        { a: "dWBTC",  b: "dUSDC",  fee: 3000,  priceAinB: 65000, tickSpacing: 60  },
        { a: "dDAI",   b: "dUSDC",  fee: 500,   priceAinB: 1,     tickSpacing: 10  },
        { a: "dWETH",  b: "dMATIC", fee: 3000,  priceAinB: 4000,  tickSpacing: 60  },
        { a: "dLINK",  b: "dUSDC",  fee: 10000, priceAinB: 15,    tickSpacing: 200 },
    ];

    const pools = {};

    for (const cfg of POOL_CONFIG) {
        const pairName = `${cfg.a}/${cfg.b}`;
        log(`\n  Creating pool: ${pairName} (fee=${cfg.fee / 10000}%)`, c.yellow);

        const addrA = tokens[cfg.a].address;
        const addrB = tokens[cfg.b].address;
        const decA  = tokens[cfg.a].decimals;
        const decB  = tokens[cfg.b].decimals;

        // Token0 is always the lower address. sqrt ratio uses raw amount1/amount0.
        let token0Addr;
        let token1Addr;
        let amount0;
        let amount1;
        if (addrA.toLowerCase() < addrB.toLowerCase()) {
            token0Addr = addrA;
            token1Addr = addrB;
            amount0 = 10n ** BigInt(decA);
            amount1 = BigInt(cfg.priceAinB) * 10n ** BigInt(decB);
        } else {
            token0Addr = addrB;
            token1Addr = addrA;
            amount0 = BigInt(cfg.priceAinB) * 10n ** BigInt(decB);
            amount1 = 10n ** BigInt(decA);
        }

        let poolAddress = await factory.getPool(token0Addr, token1Addr, cfg.fee);
        if (poolAddress === ethers.ZeroAddress) {
            const createTx = await factory.createPool(token0Addr, token1Addr, cfg.fee, overrides);
            await createTx.wait();
            poolAddress = await factory.getPool(token0Addr, token1Addr, cfg.fee);
            ok(`Pool created → ${poolAddress}`);
        } else {
            info(`Pool already exists → ${poolAddress} (skipping create)`);
        }

        const sqrtPriceX96 = encodeSqrtRatioX96(amount1, amount0);
        const pool = new ethers.Contract(poolAddress, PoolArt.abi, signer);
        const slot0 = await pool.slot0();
        if (slot0.sqrtPriceX96 === 0n) {
            const initTx = await pool.initialize(sqrtPriceX96, overrides);
            await initTx.wait();
            info(`Initialized at sqrtPriceX96 = ${sqrtPriceX96.toString()}`);
        } else {
            info(`Pool already initialized (sqrtPriceX96 = ${slot0.sqrtPriceX96.toString()})`);
        }

        pools[pairName] = { address: poolAddress, token0: token0Addr, token1: token1Addr, fee: cfg.fee };
    }

    // ── STEP 4: Add Initial Liquidity via NonfungiblePositionManager ─────────────────
    step(4, "Adding Seed Liquidity (Minting NFTs)");
    sep();

    const npm = new ethers.Contract(npmAddress, NPMArt.abi, signer);

    for (const [pairName, pool] of Object.entries(pools)) {
        const [symA, symB] = pairName.split("/");
        log(`\n  Minting NFT liquidity for: ${pairName}`, c.yellow);

        const t0 = tokens[symA].address.toLowerCase() < tokens[symB].address.toLowerCase()
            ? tokens[symA]
            : tokens[symB];
        const t1 = t0 === tokens[symA] ? tokens[symB] : tokens[symA];

        // Provide up to 5000 of each token (accounting for decimals) 
        // Full range mathematically determines exactly how much is taken of each.
        const amt0 = ethers.parseUnits("5000", t0.decimals);
        const amt1 = ethers.parseUnits("5000", t1.decimals);

        await (await t0.contract.approve(npmAddress, amt0, overrides)).wait();
        await (await t1.contract.approve(npmAddress, amt1, overrides)).wait();
        info("Approved NonfungiblePositionManager");

        const poolContract = new ethers.Contract(pool.address, PoolArt.abi, signer);
        const spacing = Number(await poolContract.tickSpacing());
        const { tickLower, tickUpper } = fullRangeTicks(spacing);

        const mintParams = {
            token0: pool.token0,
            token1: pool.token1,
            fee: pool.fee,
            tickLower: tickLower,
            tickUpper: tickUpper,
            amount0Desired: amt0,
            amount1Desired: amt1,
            amount0Min: 0n,
            amount1Min: 0n,
            recipient: deployer,
            deadline: Math.floor(Date.now() / 1000) + 3600
        };

        const mintTx = await npm.mint(mintParams, overrides);
        const receipt = await mintTx.wait();

        // Try to parse the IncreaseLiquidity event to find the Token ID if possible
        const eventTopic = ethers.id("IncreaseLiquidity(uint256,uint128,uint256,uint256)");
        const logEntry = receipt.logs.find(l => l.topics[0] === eventTopic);
        let mintedId = "?";
        if (logEntry) {
            mintedId = BigInt(logEntry.topics[1]).toString();
        }

        ok(`Liquidity NFT minted for ${pairName} (Token ID: ${mintedId})`);
    }

    // ── STEP 5: Save deployment info ───────────────────────────────────────
    step(5, "Saving Deployment Info");
    sep();

    const deploymentInfo = {
        network: "amoy",
        chainId: network.chainId.toString(),
        deployedAt: new Date().toISOString(),
        deployer,
        explorerBase: "https://amoy.polygonscan.com/address/",
        contracts: {
            WETH9:                    weth9Address,
            Factory:                  factoryAddress,
            SwapRouter:               routerAddress,
            PositionDescriptor:       descAddress,
            NonfungiblePositionManager: npmAddress,
            LiquidityHelper:          liqHelperAddr,
        },
        tokens: Object.fromEntries(
            Object.entries(tokens).map(([sym, t]) => [
                sym, { address: t.address, decimals: t.decimals }
            ])
        ),
        pools: Object.fromEntries(
            Object.entries(pools).map(([name, p]) => [name, p])
        ),
    };

    const deploymentsDir = path.join(__dirname, "..", "deployments");
    if (!fs.existsSync(deploymentsDir)) fs.mkdirSync(deploymentsDir);

    const timestamp = Date.now();
    fs.writeFileSync(
        path.join(deploymentsDir, `amoy-${timestamp}.json`),
        JSON.stringify(deploymentInfo, null, 2)
    );
    fs.writeFileSync(
        path.join(deploymentsDir, "amoy-latest.json"),
        JSON.stringify(deploymentInfo, null, 2)
    );

    ok("Saved to deployments/amoy-latest.json");

    // ── STEP 6: prove SwapRouter + pool (optional happy-path check) ──────
    step(6, "Smoke test: SwapRouter dWETH → dUSDC");
    sep();
    const swapRouterC = new ethers.Contract(routerAddress, RouterArt.abi, signer);
    const swapAmt = ethers.parseEther("0.01");
    await (await tokens.dWETH.contract.approve(routerAddress, swapAmt, overrides)).wait();
    const swapParams = {
        tokenIn: tokens.dWETH.address,
        tokenOut: tokens.dUSDC.address,
        fee: 3000,
        recipient: deployer,
        deadline: Math.floor(Date.now() / 1000) + 3600,
        amountIn: swapAmt,
        amountOutMinimum: 0n,
        sqrtPriceLimitX96: 0,
    };
    await (await swapRouterC.exactInputSingle(swapParams, overrides)).wait();
    ok("exactInputSingle succeeded (pool + router OK)");

    // ── Print summary ──────────────────────────────────────────────────────
    log("\n" + "═".repeat(68), c.cyan);
    log("  🎉 HACKATHON DEPLOYMENT COMPLETE!", c.bold + c.green);
    log("═".repeat(68), c.cyan);

    log("\n📦 Protocol Contracts", c.bold);
    info(`WETH9                      : ${weth9Address}`);
    info(`Factory                    : ${factoryAddress}`);
    info(`SwapRouter                 : ${routerAddress}`);
    info(`PositionDescriptor         : ${descAddress}`);
    info(`NonfungiblePositionManager : ${npmAddress}`);
    info(`LiquidityHelper            : ${liqHelperAddr}`);

    log("\n🪙 Demo Tokens", c.bold);
    for (const [sym, t] of Object.entries(tokens)) {
        info(`${sym.padEnd(8)} (${String(t.decimals).padStart(2)} dec) : ${t.address}`);
    }

    log("\n💧 Liquidity Pools", c.bold);
    for (const [name, p] of Object.entries(pools)) {
        info(`${name.padEnd(16)} : ${p.address}  [fee=${p.fee}]`);
    }

    log("\n🔍 View on Explorer", c.bold);
    log(`  https://amoy.polygonscan.com/address/${factoryAddress}`, c.blue);

    log("\n💡 Next steps", c.bold);
    log("  Load deployments/amoy-latest.json — Step 6 already verified a router swap.\n", c.green);
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error("\n❌ Deployment failed:");
        console.error(err.message || err);
        process.exit(1);
    });
