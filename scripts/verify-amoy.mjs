/**
 * verify-amoy.mjs
 * ===============
 * Script to verify your deployed Amoy contracts on Polygonscan.
 * 
 * Usage:
 *   node scripts/verify-amoy.mjs
 *
 * Ensure you have POLYGONSCAN_API_KEY in your .env file and that your hardhat.config.ts 
 * has your `@nomicfoundation/hardhat-verify` plugin correctly configured for amoy.
 */

import fs from "fs";
import path from "path";
import { execSync } from "child_process";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ─── Minimal load environment ────────────────────────────────────────────────
const envPath = path.join(__dirname, "..", ".env");
if (fs.existsSync(envPath)) {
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

if (!process.env.POLYGONSCAN_API_KEY) {
    console.warn("⚠️  WARNING: POLYGONSCAN_API_KEY not found in .env. Verification may fail.");
}

// ─── Helpers ─────────────────────────────────────────────────────────────────
const c = { green: "\x1b[32m", yellow: "\x1b[33m", red: "\x1b[31m", reset: "\x1b[0m" };
const log = (msg, col = c.reset) => console.log(`${col}${msg}${c.reset}`);

function verify(address, argsStr = "") {
    log(`Verifying ${address}...`, c.yellow);
    try {
        const cmd = `npx hardhat verify --network amoy ${address} ${argsStr}`;
        // execSync allows us to see standard output and verify in sequence
        execSync(cmd, { stdio: "inherit" });
        log(`✅ Success!\n`, c.green);
    } catch (error) {
        log(`❌ Failed to verify ${address} (It might already be verified, or check API key)\n`, c.red);
    }
}

// ─── Main ────────────────────────────────────────────────────────────────────
function main() {
    log("\n🔍 AMM v3 — Polygonscan Verification Script\n");

    const deploymentsPath = path.join(__dirname, "..", "deployments", "amoy-latest.json");
    if (!fs.existsSync(deploymentsPath)) {
        console.error("❌ deployments/amoy-latest.json not found! Run deployment script first.");
        process.exit(1);
    }

    let config;
    try {
        config = JSON.parse(fs.readFileSync(deploymentsPath, "utf8"));
    } catch (e) {
        console.error("❌ Failed to parse amoy-latest.json:", e);
        process.exit(1);
    }

    const cAddr = config.contracts;

    log("────────────────────── PROTOCOL CONTRACTS ──────────────────────");

    // verify(cAddr.WETH9);
    // verify(cAddr.Factory);
    // verify(cAddr.LiquidityHelper);
    // verify(cAddr.PositionDescriptor);

    // // SwapRouter constructor: factory, weth9
    // verify(cAddr.SwapRouter, `${cAddr.Factory} ${cAddr.WETH9}`);

    // // NPM constructor: factory, weth9, descriptor
    // verify(cAddr.NonfungiblePositionManager, `${cAddr.Factory} ${cAddr.WETH9} ${cAddr.PositionDescriptor}`);


    log("────────────────────────── DEMO TOKENS ─────────────────────────");
    // Matching configs used during deployment:
    const TOKEN_CONFIG = [
        { name: "Demo USD Coin", symbol: "dUSDC", decimals: 6 },
        { name: "Demo Wrapped Ether", symbol: "dWETH", decimals: 18 },
        { name: "Demo Wrapped Bitcoin", symbol: "dWBTC", decimals: 8 },
        { name: "Demo Dai Stablecoin", symbol: "dDAI", decimals: 18 },
        { name: "Demo Matic Token", symbol: "dMATIC", decimals: 18 },
        { name: "Demo Chainlink", symbol: "dLINK", decimals: 18 },
    ];

    for (const token of TOKEN_CONFIG) {
        const addrInfo = config.tokens[token.symbol];
        if (addrInfo && addrInfo.address) {
            // Must wrap token names in quotes since they contain spaces
            verify(addrInfo.address, `"${token.name}" "${token.symbol}" ${token.decimals}`);
        } else {
            console.warn(`Skipping ${token.symbol}, address not found.`);
        }
    }

    log("\n🎉 Verification suite finished! Check the links outputted above.", c.green);
}

main();
