/**
 * deploy-amoy.ts
 * ===============
 * Hardhat TypeScript deploy script for Polygon Amoy testnet.
 *
 * Deploys:
 *   - Protocol contracts: WETH9, UniswapV3Factory, SwapRouter, NonfungibleTokenPositionDescriptor, NonfungiblePositionManager, LiquidityHelper
 *   - 6 demo tokens:  dUSDC (6 dec), dWETH (18), dWBTC (8), dDAI (18), dMATIC (18), dLINK (18)
 *   - 5 liquidity pools with realistic prices and seed liquidity
 *
 * Run:
 *   npx hardhat run scripts/deploy-amoy.ts --network amoy
 *
 * Optional: SEED_LIQUIDITY (default 1e9), SEED_TICK_RANGE_MULT (default 100), SEED_USE_FULL_RANGE=1 for full range.
 *
 * Prerequisites:
 *   - .env with AMOY_RPC_URL and DEPLOYER_PRIVATE_KEY
 *   - npx hardhat compile
 *   - Wallet funded with Amoy MATIC: https://faucet.polygon.technology
 */

import hre from "hardhat";
import { ethers } from "ethers";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

// Hardhat v3: config paths
const __filename = fileURLToPath(import.meta.url);
const __dirname  = path.dirname(__filename);

async function getDeployerAndHelpers() {
    const networkConfig = hre.config.networks[(hre.network as any).name];
    const rpcUrl = (networkConfig as any)?.url || "http://127.0.0.1:8545";
    const provider = new ethers.JsonRpcProvider(rpcUrl);

    const accounts = (networkConfig as any).accounts;
    let deployer: ethers.Wallet;
    if (Array.isArray(accounts) && typeof accounts[0] === "string" && accounts[0].startsWith("0x")) {
        deployer = new ethers.Wallet(accounts[0], provider);
    } else {
        // Fallback for default hardhat simulated network (not guaranteed to work perfectly without hardhat-ethers)
        deployer = new ethers.Wallet("0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80", provider);
    }

    const getContractFactory = async (name: string) => {
        const artifact = await hre.artifacts.readArtifact(name);
        return new ethers.ContractFactory(artifact.abi, artifact.bytecode, deployer);
    };

    const getContractAt = async (name: string, address: string) => {
        const artifact = await hre.artifacts.readArtifact(name);
        return new ethers.Contract(address, artifact.abi, deployer);
    };

    return { deployer, getContractFactory, getContractAt, provider };
}


// ─── Color helpers ────────────────────────────────────────────────────────────
const C = {
    reset:  "\x1b[0m",  bold:   "\x1b[1m",
    green:  "\x1b[32m", blue:   "\x1b[34m",
    yellow: "\x1b[33m", cyan:   "\x1b[36m", gray: "\x1b[90m",
};
const log  = (m: string, col = C.reset) => console.log(`${col}${m}${C.reset}`);
const ok   = (m: string) => log(`  ✅ ${m}`, C.green);
const info = (m: string) => log(`  ℹ  ${m}`, C.blue);
const step = (n: number, m: string) => log(`\n━━━ STEP ${n}: ${m}`, C.cyan + C.bold);
const sep  = () => log("─".repeat(68), C.gray);

const DEFAULT_SEED_LIQUIDITY = 1_000_000_000n; // 1e9

function sqrtBigInt(n: bigint): bigint {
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

/** sqrtPriceX96 = floor(sqrt(amount1/amount0) * 2^96) */
function encodeSqrtRatioX96(amount1: bigint, amount0: bigint): bigint {
    if (amount0 <= 0n || amount1 <= 0n) throw new Error("encodeSqrtRatioX96: amounts must be positive");
    return sqrtBigInt((amount1 << 192n) / amount0);
}

function fullRangeTicks(spacing: number): { tickLower: number; tickUpper: number } {
    const MIN = -887272;
    const MAX = 887272;
    const tickLower = Math.trunc(MIN / spacing) * spacing;
    const tickUpper = Math.trunc(MAX / spacing) * spacing;
    return { tickLower, tickUpper };
}

function concentratedRangeTicks(currentTick: number, tickSpacing: number, multPerSide: number): { tickLower: number; tickUpper: number } {
    const half = multPerSide * tickSpacing;
    let tickLower = Math.floor((currentTick - half) / tickSpacing) * tickSpacing;
    let tickUpper = Math.ceil((currentTick + half) / tickSpacing) * tickSpacing;
    if (tickUpper <= tickLower) tickUpper = tickLower + tickSpacing;
    const fr = fullRangeTicks(tickSpacing);
    tickLower = Math.max(tickLower, fr.tickLower);
    tickUpper = Math.min(tickUpper, fr.tickUpper);
    if (tickUpper <= tickLower) tickUpper = Math.min(fr.tickUpper, tickLower + tickSpacing * 10);
    return { tickLower, tickUpper };
}

// ─── Token config ─────────────────────────────────────────────────────────────
interface TokenCfg {
    name: string; symbol: string; decimals: number; mintAmount: string;
}

const TOKENS: TokenCfg[] = [
    { name: "Demo USD Coin",        symbol: "dUSDC",  decimals: 6,  mintAmount: "500000000" },
    { name: "Demo Wrapped Ether",   symbol: "dWETH",  decimals: 18, mintAmount: "5000000" },
    { name: "Demo Wrapped Bitcoin", symbol: "dWBTC",  decimals: 8,  mintAmount: "50000000" },
    { name: "Demo Dai Stablecoin",  symbol: "dDAI",   decimals: 18, mintAmount: "500000000" },
    { name: "Demo Matic Token",     symbol: "dMATIC", decimals: 18, mintAmount: "100000000" },
    { name: "Demo Chainlink Token", symbol: "dLINK",  decimals: 18, mintAmount: "50000000" },
];

// ─── Pool config ──────────────────────────────────────────────────────────────
// priceAinB: how many of tokenB per 1 tokenA (e.g. 1 dWETH = 3000 dUSDC)
interface PoolCfg {
    symA: string; symB: string; fee: number; priceAinB: number; tickSpacing: number;
}

const POOLS: PoolCfg[] = [
    { symA: "dWETH",  symB: "dUSDC",  fee: 3000,  priceAinB: 3000,  tickSpacing: 60  },
    { symA: "dWBTC",  symB: "dUSDC",  fee: 3000,  priceAinB: 65000, tickSpacing: 60  },
    { symA: "dDAI",   symB: "dUSDC",  fee: 500,   priceAinB: 1,     tickSpacing: 10  },
    { symA: "dWETH",  symB: "dMATIC", fee: 3000,  priceAinB: 4000,  tickSpacing: 60  },
    { symA: "dLINK",  symB: "dUSDC",  fee: 10000, priceAinB: 15,    tickSpacing: 200 },
];

// ─── Main ─────────────────────────────────────────────────────────────────────
async function main() {
    const g = globalThis as unknown as { __AMM_DEPLOY_AMOY_TS__?: boolean };
    if (g.__AMM_DEPLOY_AMOY_TS__) {
        console.error("❌ deploy-amoy.ts is already executing in this process.");
        process.exit(1);
    }
    g.__AMM_DEPLOY_AMOY_TS__ = true;

    log("\n🚀 AMM v3 — Polygon Amoy Hackathon Deployment\n", C.bold + C.cyan);

    const { deployer, getContractFactory, getContractAt, provider } = await getDeployerAndHelpers();
    const deployerAddr = await deployer.getAddress();
    const network = await provider.getNetwork();
    const balance = await provider.getBalance(deployerAddr);

    info(`Network   : ${network.name} (chainId: ${network.chainId})`);
    info(`Deployer  : ${deployerAddr}`);
    info(`Balance   : ${ethers.formatEther(balance)} MATIC`);

    if (balance < ethers.parseEther("0.1")) {
        log("  ⚠  Low balance! Get testnet MATIC: https://faucet.polygon.technology", C.yellow);
    }

    // ── Step 1: Protocol Contracts ────────────────────────────────────────────
    step(1, "Protocol Contracts");
    sep();

    log("  Deploying WETH9...", C.yellow);
    const WETH9Factory = await getContractFactory("WETH9");
    const weth9 = await WETH9Factory.deploy();
    await weth9.waitForDeployment();
    const weth9Addr = await weth9.getAddress();
    ok(`WETH9                      → ${weth9Addr}`);

    log("  Deploying UniswapV3Factory...", C.yellow);
    const FactoryFactory = await getContractFactory("UniswapV3Factory");
    const factory = await FactoryFactory.deploy();
    await factory.waitForDeployment();
    const factoryAddr = await factory.getAddress();
    ok(`UniswapV3Factory           → ${factoryAddr}`);

    log("  Deploying SwapRouter...", C.yellow);
    const RouterFactory = await getContractFactory("SwapRouter");
    const router = await RouterFactory.deploy(factoryAddr, weth9Addr);
    await router.waitForDeployment();
    const routerAddr = await router.getAddress();
    ok(`SwapRouter                 → ${routerAddr}`);
    
    log("  Deploying NonfungibleTokenPositionDescriptor...", C.yellow);
    const DescriptorFactory = await getContractFactory("NonfungibleTokenPositionDescriptor");
    const descriptor = await DescriptorFactory.deploy();
    await descriptor.waitForDeployment();
    const descriptorAddr = await descriptor.getAddress();
    ok(`NFT Descriptor             → ${descriptorAddr}`);

    log("  Deploying NonfungiblePositionManager...", C.yellow);
    const NPMFactory = await getContractFactory("NonfungiblePositionManager");
    const npm = await NPMFactory.deploy(factoryAddr, weth9Addr, descriptorAddr);
    await npm.waitForDeployment();
    const npmAddr = await npm.getAddress();
    ok(`NonfungiblePositionManager → ${npmAddr}`);

    log("  Deploying LiquidityHelper...", C.yellow);
    const LiqFactory = await getContractFactory("LiquidityHelper");
    const liqHelper = await LiqFactory.deploy();
    await liqHelper.waitForDeployment();
    const liqHelperAddr = await liqHelper.getAddress();
    ok(`LiquidityHelper            → ${liqHelperAddr}`);

    // ── Step 2: Deploy Demo Tokens ────────────────────────────────────────────
    step(2, "Demo Tokens");
    sep();

    const tokenAddresses: Record<string, string> = {};
    const tokenDecimals: Record<string, number>  = {};
    const tokenContracts: Record<string, any>    = {};

    const ERC20Factory = await getContractFactory("TestERC20");

    for (const cfg of TOKENS) {
        log(`  Deploying ${cfg.symbol}...`, C.yellow);
        const token = await ERC20Factory.deploy(cfg.name, cfg.symbol, cfg.decimals);
        await token.waitForDeployment();
        const addr = await token.getAddress();

        // Mint initial supply to deployer
        const mintAmt = ethers.parseUnits(cfg.mintAmount, cfg.decimals);
        const mintTx = await token.mint(deployerAddr, mintAmt);
        await mintTx.wait();

        ok(`${cfg.symbol.padEnd(8)} (${String(cfg.decimals).padStart(2)} dec) → ${addr}  [minted ${Number(cfg.mintAmount).toLocaleString()}]`);

        tokenAddresses[cfg.symbol] = addr;
        tokenDecimals[cfg.symbol]  = cfg.decimals;
        tokenContracts[cfg.symbol] = token;
    }

    // ── Step 3: Create & Initialize Pools ─────────────────────────────────────
    step(3, "Create & Initialize Pools");
    sep();

    const factoryContract = await getContractAt("UniswapV3Factory", factoryAddr);
    const poolAddresses: Record<string, string> = {};

    for (const cfg of POOLS) {
        const pairName = `${cfg.symA}/${cfg.symB}`;
        log(`\n  Pool: ${pairName} (${cfg.fee / 10000}% fee)`, C.yellow);

        const addrA = tokenAddresses[cfg.symA];
        const addrB = tokenAddresses[cfg.symB];
        const decA  = tokenDecimals[cfg.symA];
        const decB  = tokenDecimals[cfg.symB];

        // Determine token0 / token1 (sorted by address, lower = token0)
        const aIsToken0 = addrA.toLowerCase() < addrB.toLowerCase();
        const [token0Addr, token1Addr, dec0, dec1] = aIsToken0
            ? [addrA, addrB, decA, decB]
            : [addrB, addrA, decB, decA];

        let amount0: bigint;
        let amount1: bigint;
        if (aIsToken0) {
            amount0 = 10n ** BigInt(dec0);
            amount1 = BigInt(cfg.priceAinB) * 10n ** BigInt(dec1);
        } else {
            amount0 = BigInt(cfg.priceAinB) * 10n ** BigInt(dec1);
            amount1 = 10n ** BigInt(decA);
        }

        let poolAddr = await factoryContract.getPool(token0Addr, token1Addr, cfg.fee);
        if (poolAddr === ethers.ZeroAddress) {
            await (await factoryContract.createPool(token0Addr, token1Addr, cfg.fee)).wait();
            poolAddr = await factoryContract.getPool(token0Addr, token1Addr, cfg.fee);
            ok(`Pool created → ${poolAddr}`);
        } else {
            info(`Pool already exists → ${poolAddr}`);
        }

        const sp = encodeSqrtRatioX96(amount1, amount0);
        const pool = await getContractAt("UniswapV3Pool", poolAddr);
        const slot0 = await pool.slot0();
        if (slot0.sqrtPriceX96 === 0n) {
            await (await pool.initialize(sp)).wait();
            info(`Initialized: 1 ${cfg.symA} = ${cfg.priceAinB} ${cfg.symB}`);
        } else {
            info(`Pool already initialized (sqrtPriceX96=${slot0.sqrtPriceX96})`);
        }

        poolAddresses[pairName] = poolAddr;
    }

    // ── Step 4: Seed Liquidity (LiquidityHelper — reliable mint callback path) ─
    step(4, "Seeding Liquidity via LiquidityHelper");
    sep();

    const liqHelperContract = await getContractAt("LiquidityHelper", liqHelperAddr);

    for (const cfg of POOLS) {
        const pairName = `${cfg.symA}/${cfg.symB}`;
        log(`\n  Adding seed liquidity: ${pairName}`, C.yellow);

        const addrA = tokenAddresses[cfg.symA];
        const addrB = tokenAddresses[cfg.symB];

        const token0Addr = addrA.toLowerCase() < addrB.toLowerCase() ? addrA : addrB;
        const token1Addr = token0Addr === addrA ? addrB : addrA;
        const sym0 = token0Addr === addrA ? cfg.symA : cfg.symB;
        const sym1 = sym0 === cfg.symA ? cfg.symB : cfg.symA;

        await (await tokenContracts[sym0].approve(liqHelperAddr, ethers.MaxUint256)).wait();
        await (await tokenContracts[sym1].approve(liqHelperAddr, ethers.MaxUint256)).wait();
        info(`Approved ${sym0} + ${sym1} for LiquidityHelper`);

        const poolAddr = poolAddresses[pairName];
        const poolC = await getContractAt("UniswapV3Pool", poolAddr);
        const spacing = Number(await poolC.tickSpacing());
        const { tickLower, tickUpper } = fullRangeTicks(spacing);

        const LIQUIDITY = process.env.SEED_LIQUIDITY ? BigInt(process.env.SEED_LIQUIDITY) : DEFAULT_SEED_LIQUIDITY;
        await (
            await liqHelperContract.addLiquidity(
                poolAddr,
                token0Addr,
                token1Addr,
                deployerAddr,
                tickLower,
                tickUpper,
                LIQUIDITY
            )
        ).wait();
        ok(`Liquidity seeded → ${pairName}`);
    }

    // ── Step 5: Save Results ───────────────────────────────────────────────────
    step(5, "Saving Deployment Info");
    sep();

    const result = {
        network:     network.name,
        chainId:     network.chainId.toString(),
        deployedAt:  new Date().toISOString(),
        deployer:    deployerAddr,
        explorerBase: "https://amoy.polygonscan.com/address/",
        contracts: {
            WETH9:                     weth9Addr,
            Factory:                   factoryAddr,
            SwapRouter:                routerAddr,
            PositionDescriptor:        descriptorAddr,
            NonfungiblePositionManager: npmAddr,
            LiquidityHelper:           liqHelperAddr,
        },
        tokens: Object.fromEntries(
            TOKENS.map(t => [t.symbol, { address: tokenAddresses[t.symbol], decimals: t.decimals }])
        ),
        pools: Object.fromEntries(
            POOLS.map(p => [`${p.symA}/${p.symB}`, {
                address: poolAddresses[`${p.symA}/${p.symB}`],
                fee:     p.fee,
                price:   `1 ${p.symA} = ${p.priceAinB} ${p.symB}`,
            }])
        ),
    };

    const deploymentsDir = path.join(__dirname, "..", "deployments");
    if (!fs.existsSync(deploymentsDir)) fs.mkdirSync(deploymentsDir);

    const filename = `amoy-${Date.now()}.json`;
    fs.writeFileSync(path.join(deploymentsDir, filename),         JSON.stringify(result, null, 2));
    fs.writeFileSync(path.join(deploymentsDir, "amoy-latest.json"), JSON.stringify(result, null, 2));
    ok(`Saved → deployments/amoy-latest.json`);

    step(6, "Smoke test: SwapRouter dWETH → dUSDC");
    sep();
    const routerC = await getContractAt("SwapRouter", routerAddr);
    const swapAmt = ethers.parseEther("0.01");
    await (await tokenContracts.dWETH.approve(routerAddr, swapAmt)).wait();
    await (
        await routerC.exactInputSingle({
            tokenIn: tokenAddresses.dWETH,
            tokenOut: tokenAddresses.dUSDC,
            fee: 3000,
            recipient: deployerAddr,
            deadline: Math.floor(Date.now() / 1000) + 3600,
            amountIn: swapAmt,
            amountOutMinimum: 0n,
            sqrtPriceLimitX96: 0,
        })
    ).wait();
    ok("exactInputSingle succeeded (pool + router OK)");

    // ── Final Summary ─────────────────────────────────────────────────────────
    log("\n" + "═".repeat(68), C.cyan);
    log("  🎉 HACKATHON DEPLOYMENT COMPLETE!", C.bold + C.green);
    log("═".repeat(68), C.cyan);

    log("\n📦 Protocol Contracts", C.bold);
    info(`WETH9                      : ${weth9Addr}`);
    info(`Factory                    : ${factoryAddr}`);
    info(`SwapRouter                 : ${routerAddr}`);
    info(`PositionDescriptor         : ${descriptorAddr}`);
    info(`NonfungiblePositionManager : ${npmAddr}`);
    info(`LiquidityHelper            : ${liqHelperAddr}`);

    log("\n🪙 Demo Tokens", C.bold);
    for (const t of TOKENS) {
        info(`${t.symbol.padEnd(8)} (${String(t.decimals).padStart(2)} dec) : ${tokenAddresses[t.symbol]}`);
    }

    log("\n💧 Pools", C.bold);
    for (const p of POOLS) {
        const name = `${p.symA}/${p.symB}`;
        info(`${name.padEnd(16)} fee=${p.fee} : ${poolAddresses[name]}`);
    }

    log("\n🔍 Explorer");
    log(`  https://amoy.polygonscan.com/address/${factoryAddr}\n`, C.blue);

    log("💡 Next steps:", C.bold);
    log("  Load deployments/amoy-latest.json — Step 6 verified a live swap.\n", C.green);
}

main()
    .then(() => process.exit(0))
    .catch((err) => {
        console.error("\n❌ Deployment failed:", err.message ?? err);
        process.exit(1);
    });
