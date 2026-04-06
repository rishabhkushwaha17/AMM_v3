import "dotenv/config"; // loads .env into process.env automatically
import hardhatToolboxViemPlugin from "@nomicfoundation/hardhat-toolbox-viem";
import "@nomicfoundation/hardhat-ethers";
import { defineConfig } from "hardhat/config";

/** Hardhat account #0 — only used when env keys are missing/invalid so `compile` can load config. */
const HH_DEV_KEY = <string>process.env.PRIVATE_KEY;

function normalizePrivateKey(raw: string | undefined, fallback: string): string {
  const s = (raw?.trim() || fallback).trim();
  if (s.includes("YOUR_") || s.length < 32) return HH_DEV_KEY;
  const with0x = s.startsWith("0x") ? s : `0x${s}`;
  return /^0x[0-9a-fA-F]{64}$/.test(with0x) ? with0x : HH_DEV_KEY;
}

const AMOY_RPC_URL = process.env.AMOY_RPC_URL || "https://rpc-amoy.polygon.technology";
const DEPLOYER_PRIVATE_KEY = normalizePrivateKey(
  process.env.DEPLOYER_PRIVATE_KEY,
  HH_DEV_KEY,
);
const SEPOLIA_RPC_URL = process.env.SEPOLIA_RPC_URL || "https://sepolia.infura.io/v3/YOUR_PROJECT_ID";
const SEPOLIA_PRIVATE_KEY = normalizePrivateKey(
  process.env.SEPOLIA_PRIVATE_KEY,
  DEPLOYER_PRIVATE_KEY,
);

export default defineConfig({
  plugins: [hardhatToolboxViemPlugin],
  solidity: {
    version: "0.8.20",
    settings: {
      optimizer: {
        enabled: true,
        runs: 800,
      },
      viaIR: true,
    },
  },
  networks: {
    hardhat: {
      type: "edr-simulated",
      chainType: "l1",
    },
    localhost: {
      type: "http",
      chainType: "l1",
      url: "http://127.0.0.1:8545",
    },
    amoy: {
      type: "http",
      chainType: "l1",
      url: AMOY_RPC_URL,
      accounts: [DEPLOYER_PRIVATE_KEY],
    },
    sepolia: {
      type: "http",
      chainType: "l1",
      url: SEPOLIA_RPC_URL,
      accounts: [SEPOLIA_PRIVATE_KEY],
    },
  },
});
