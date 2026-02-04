import fs from "fs";
import path from "path";
import { ethers } from "ethers";

async function main() {
    console.log(" Deploying Uniswap V3 AMM Contracts...\n");

    // Connect to local Hardhat node
    const provider = new ethers.JsonRpcProvider();

    // Get signers from the Hardhat node
    const accounts = await provider.listAccounts();
    if (accounts.length === 0) {
        throw new Error("No accounts available. Make sure Hardhat node is running.");
    }

    // Use the first account as deployer
    const deployer = await provider.getSigner(0);
    const deployerAddress = await deployer.getAddress();

    console.log("Deploying from:", deployerAddress);
    console.log("Account balance:", ethers.formatEther(await provider.getBalance(deployerAddress)), "ETH\n");

    // Read contract artifacts
    const artifactsPath = path.join(process.cwd(), "artifacts", "contracts");

    // Helper function to deploy a contract
    async function deployContract(name, contractPath, args = []) {
        const artifact = JSON.parse(
            fs.readFileSync(path.join(artifactsPath, contractPath, `${name}.json`), "utf8")
        );
        const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, deployer);
        const contract = await factory.deploy(...args);
        await contract.waitForDeployment();
        const address = await contract.getAddress();
        return { contract, address };
    }

    // Deploy WETH9
    console.log("1. Deploying WETH9...");
    const { address: weth9Address } = await deployContract("WETH9", "test/WETH9.sol");
    console.log(" WETH9 deployed to:", weth9Address);

    // Deploy Factory
    console.log("\n2. Deploying UniswapV3Factory...");
    const { address: factoryAddress } = await deployContract("UniswapV3Factory", "core/UniswapV3Factory.sol");
    console.log(" Factory deployed to:", factoryAddress);

    // Deploy SwapRouter
    console.log("\n3. Deploying SwapRouter...");
    const { address: swapRouterAddress } = await deployContract(
        "SwapRouter",
        "periphery/SwapRouter.sol",
        [factoryAddress, weth9Address]
    );
    console.log(" SwapRouter deployed to:", swapRouterAddress);

    // Deploy NonfungiblePositionManager
    console.log("\n4. Deploying NonfungiblePositionManager...");
    const { address: nftPositionManagerAddress } = await deployContract(
        "NonfungiblePositionManager",
        "periphery/NonfungiblePositionManager.sol",
        [factoryAddress, weth9Address]
    );
    console.log(" NonfungiblePositionManager deployed to:", nftPositionManagerAddress);

    // Deploy Test Tokens
    console.log("\n5. Deploying Test Tokens...");
    const { address: tokenAAddress } = await deployContract(
        "TestERC20",
        "test/TestERC20.sol",
        ["Token A", "TKA", 18]
    );
    console.log(" Token A deployed to:", tokenAAddress);

    const { address: tokenBAddress } = await deployContract(
        "TestERC20",
        "test/TestERC20.sol",
        ["Token B", "TKB", 18]
    );
    console.log(" Token B deployed to:", tokenBAddress);

    // Summary
    console.log("\n" + "=".repeat(60));
    console.log("DEPLOYMENT SUMMARY");
    console.log("=".repeat(60));
    console.log("\nCore Contracts:");
    console.log("   WETH9:                    ", weth9Address);
    console.log("   Factory:                  ", factoryAddress);

    console.log("\nPeriphery Contracts:");
    console.log("   SwapRouter:               ", swapRouterAddress);
    console.log("   NFT Position Manager:     ", nftPositionManagerAddress);

    console.log("\nTest Tokens:");
    console.log("   Token A (TKA):            ", tokenAAddress);
    console.log("   Token B (TKB):            ", tokenBAddress);

    console.log("\n" + "=".repeat(60));
    console.log("Deployment Complete!");
    console.log("=".repeat(60));

    // Get network info
    const network = await provider.getNetwork();

    // Save deployment info
    const deploymentInfo = {
        network: "localhost",
        chainId: network.chainId.toString(),
        contracts: {
            WETH9: weth9Address,
            Factory: factoryAddress,
            SwapRouter: swapRouterAddress,
            NonfungiblePositionManager: nftPositionManagerAddress,
            TestTokens: {
                TokenA: tokenAAddress,
                TokenB: tokenBAddress,
            },
        },
        timestamp: new Date().toISOString(),
    };

    const deploymentPath = path.join(process.cwd(), "deployments");
    if (!fs.existsSync(deploymentPath)) {
        fs.mkdirSync(deploymentPath);
    }

    fs.writeFileSync(
        path.join(deploymentPath, `deployment-${Date.now()}.json`),
        JSON.stringify(deploymentInfo, null, 2)
    );

    fs.writeFileSync(
        path.join(deploymentPath, "latest.json"),
        JSON.stringify(deploymentInfo, null, 2)
    );

    console.log("\n Deployment info saved to deployments/latest.json");
    console.log("\n All contracts deployed successfully!");
}

main()
    .then(() => process.exit(0))
    .catch((error) => {
        console.error("\n Deployment failed:");
        console.error(error);
        process.exit(1);
    });
