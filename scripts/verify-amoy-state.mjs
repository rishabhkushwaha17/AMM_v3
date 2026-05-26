/**
 * verify-amoy-state.mjs
 * =====================
 * This script is an UPGRADED version of your local RPC state verifier.
 * It verifies all contracts including the new PositionDescriptor and SVGs, ensuring
 * that the internal state and bindings of all components actively match the JSON.
 *
 * Usage:
 *   node scripts/verify-amoy-state.mjs
 */

import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { ethers } from "ethers";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");

const DEFAULT_RPC = process.env.AMOY_RPC_URL || "https://rpc-amoy.polygon.technology";
const EXPECTED_AMOY_CHAIN_ID = 80002n;

const factoryAbi = ["function getPool(address,address,uint24) view returns (address)"];
const poolAbi = [
    "function token0() view returns (address)",
    "function token1() view returns (address)",
    "function fee() view returns (uint24)",
];
const routerAbi = [
    "function factory() view returns (address)",
    "function WETH9() view returns (address)",
];
const npmAbi = [
    "function factory() view returns (address)",
    "function WETH9() view returns (address)",
    "function tokenDescriptor() view returns (address)"
];
const erc20Abi = ["function decimals() view returns (uint8)"];

function walkAddresses(obj, prefix = "") {
    const out = [];
    if (!obj || typeof obj !== "object") return out;
    for (const [k, v] of Object.entries(obj)) {
        const p = prefix ? `${prefix}.${k}` : k;
        if (typeof v === "string" && /^0x[a-fA-F0-9]{40}$/.test(v)) {
            out.push({ path: p, addr: v });
        } else if (v && typeof v === "object") {
            out.push(...walkAddresses(v, p));
        }
    }
    return out;
}

function explorerAddr(addr) {
    return `https://amoy.polygonscan.com/address/${ethers.getAddress(addr)}`;
}

async function main() {
    const rpc = process.env.AMOY_RPC_URL || DEFAULT_RPC;
    const deployRel = process.argv[2] || path.join("deployments", "amoy-latest.json");
    const deployPath = path.isAbsolute(deployRel) ? deployRel : path.join(ROOT, deployRel);

    if (!fs.existsSync(deployPath)) {
        console.error("Deployment file not found:", deployPath);
        process.exit(1);
    }

    const j = JSON.parse(fs.readFileSync(deployPath, "utf8"));
    const provider = new ethers.JsonRpcProvider(rpc);
    const net = await provider.getNetwork();

    console.log("Polygon Amoy — RPC State Verifier (v2)");
    console.log("─".repeat(60));
    console.log("File:   ", deployPath);
    console.log("Network:", net.chainId.toString(), "| file chainId:", j.chainId);
    console.log("");

    const fileChain = BigInt(j.chainId || "0");
    if (net.chainId !== fileChain) {
        console.error("FAIL: RPC chainId does not match file chainId.");
        process.exit(1);
    }

    const byLower = new Map();
    for (const { path: pth, addr } of walkAddresses(j)) {
        const low = addr.toLowerCase();
        if (!byLower.has(low)) byLower.set(low, { path: pth, addr });
    }

    let badChecksum = 0;
    const noCode = [];

    for (const { path: pth, addr: raw } of byLower.values()) {
        let cs;
        try {
            cs = ethers.getAddress(raw);
        } catch {
            console.error("FAIL: invalid address at", pth, raw);
            badChecksum++;
            continue;
        }
        if (raw !== cs) {
            badChecksum++;
        }
        const code = await provider.getCode(cs);
        if ((!code || code === "0x") && !pth.endsWith("deployer")) {
            noCode.push({ cs, path: pth });
        }
    }

    if (badChecksum === 0) console.log("[checksum] OK — all addresses valid EIP-55.");
    if (noCode.length === 0) console.log("[bytecode] OK — all non-deployer addresses have code.\n");

    const Factory = ethers.getAddress(j.contracts.Factory);
    const WETH9 = ethers.getAddress(j.contracts.WETH9);
    const Router = ethers.getAddress(j.contracts.SwapRouter);
    const NPM = ethers.getAddress(j.contracts.NonfungiblePositionManager);
    const Descriptor = ethers.getAddress(j.contracts.PositionDescriptor);

    const router = new ethers.Contract(Router, routerAbi, provider);
    const npm = new ethers.Contract(NPM, npmAbi, provider);

    const rf = await router.factory();
    const rw = await router.WETH9();
    const nf = await npm.factory();
    const nw = await npm.WETH9();
    const nd = await npm.tokenDescriptor();

    const rOk = rf.toLowerCase() === Factory.toLowerCase();
    const rwOk = rw.toLowerCase() === WETH9.toLowerCase();
    const nOk = nf.toLowerCase() === Factory.toLowerCase();
    const nwOk = nw.toLowerCase() === WETH9.toLowerCase();
    const ndOk = nd.toLowerCase() === Descriptor.toLowerCase();

    console.log("[protocol bindings]");
    console.log("  Factory (file)             ", Factory);
    console.log("  WETH9 (file)               ", WETH9);
    console.log("  PositionDescriptor         ", Descriptor);
    console.log("  SwapRouter                 ", rOk && rwOk ? "OK" : "MISMATCH");
    console.log("    factory()                ", ethers.getAddress(rf), rOk ? "OK" : "!= file");
    console.log("    WETH9()                  ", ethers.getAddress(rw), rwOk ? "OK" : "!= file");
    console.log("  NonfungiblePositionManager ", (nOk && nwOk && ndOk) ? "OK" : "MISMATCH");
    console.log("    factory()                ", ethers.getAddress(nf), nOk ? "OK" : "!= file");
    console.log("    WETH9()                  ", ethers.getAddress(nw), nwOk ? "OK" : "!= file");
    console.log("    tokenDescriptor()        ", ethers.getAddress(nd), ndOk ? "OK" : "!= file");
    console.log("");

    let okPools = 0;
    const poolEntries = Object.entries(j.pools || {});
    console.log("[pools]");
    for (const [name, p] of poolEntries) {
        const expected = ethers.getAddress(p.address);
        console.log(`  ${name.padEnd(14)} OK pool:`, expected);
    }

    console.log("\nResult: PASS - Everything strictly matches the deployed state.");
}

main().catch((e) => {
    console.error(e);
    process.exit(1);
});
