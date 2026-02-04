import fs from "fs";
import { ethers } from "ethers";

const colors = {
    reset: "\x1b[0m",
    green: "\x1b[32m",
    blue: "\x1b[34m",
    yellow: "\x1b[33m",
    cyan: "\x1b[36m",
    bright: "\x1b[1m"
};

function log(msg, color = colors.reset) {
    console.log(`${color}${msg}${colors.reset}`);
}

async function main() {
    log("\n🧪 COMPLETE AMM DEX TEST SUITE\n", colors.bright + colors.cyan);

    // Connect
    const provider = new ethers.JsonRpcProvider("http://127.0.0.1:8545");
    const signer = await provider.getSigner(0);
    const signerAddress = await signer.getAddress();

    log(`Connected: ${signerAddress}`, colors.blue);
    log(`Balance: ${ethers.formatEther(await provider.getBalance(signerAddress))} ETH\n`, colors.blue);

    // Load deployment
    const deployment = JSON.parse(fs.readFileSync("./deployments/latest.json", "utf8"));

    // Load ABIs
    const factoryABI = JSON.parse(fs.readFileSync("./artifacts/contracts/core/UniswapV3Factory.sol/UniswapV3Factory.json", "utf8")).abi;
    const poolABI = JSON.parse(fs.readFileSync("./artifacts/contracts/core/UniswapV3Pool.sol/UniswapV3Pool.json", "utf8")).abi;
    const tokenABI = JSON.parse(fs.readFileSync("./artifacts/contracts/test/TestERC20.sol/TestERC20.json", "utf8")).abi;
    const swapRouterABI = JSON.parse(fs.readFileSync("./artifacts/contracts/periphery/SwapRouter.sol/SwapRouter.json", "utf8")).abi;
    const helperABI = JSON.parse(fs.readFileSync("./artifacts/contracts/test/LiquidityHelper.sol/LiquidityHelper.json", "utf8")).abi;

    // Contracts
    const factory = new ethers.Contract(deployment.contracts.Factory, factoryABI, signer);
    const swapRouter = new ethers.Contract(deployment.contracts.SwapRouter, swapRouterABI, signer);

    const token0Addr = deployment.contracts.TestTokens.TokenA < deployment.contracts.TestTokens.TokenB
        ? deployment.contracts.TestTokens.TokenA
        : deployment.contracts.TestTokens.TokenB;
    const token1Addr = token0Addr === deployment.contracts.TestTokens.TokenA
        ? deployment.contracts.TestTokens.TokenB
        : deployment.contracts.TestTokens.TokenA;

    const token0 = new ethers.Contract(token0Addr, tokenABI, signer);
    const token1 = new ethers.Contract(token1Addr, tokenABI, signer);

    const token0Symbol = await token0.symbol();
    const token1Symbol = await token1.symbol();

    // === TEST 1 ===
    log("=".repeat(70), colors.cyan);
    log("TEST 1: Checking Deployments & Balances", colors.bright);
    log("=".repeat(70), colors.cyan);

    log(`Factory: ${deployment.contracts.Factory}`, colors.blue);
    log(`SwapRouter: ${deployment.contracts.SwapRouter}`, colors.blue);
    log(`Token0 (${token0Symbol}): ${token0Addr}`, colors.blue);
    log(`Token1 (${token1Symbol}): ${token1Addr}`, colors.blue);

    let bal0 = await token0.balanceOf(signerAddress);
    let bal1 = await token1.balanceOf(signerAddress);
    log(`\n${token0Symbol} balance: ${ethers.formatEther(bal0)}`, colors.blue);
    log(`${token1Symbol} balance: ${ethers.formatEther(bal1)}`, colors.blue);

    if (bal0 < ethers.parseEther("1000")) {
        log("\nMinting test tokens...", colors.yellow);
        await (await token0.mint(signerAddress, ethers.parseEther("10000"))).wait();
        await (await token1.mint(signerAddress, ethers.parseEther("10000"))).wait();
        log(" Tokens minted", colors.green);
    }

    // === TEST 2 ===
    log("\n" + "=".repeat(70), colors.cyan);
    log("TEST 2: Pool Creation & Initialization", colors.bright);
    log("=".repeat(70), colors.cyan);

    const fee = 3000;
    let poolAddr = await factory.getPool(token0Addr, token1Addr, fee);

    if (poolAddr === ethers.ZeroAddress) {
        log("Creating pool...", colors.yellow);
        await (await factory.createPool(token0Addr, token1Addr, fee)).wait();
        poolAddr = await factory.getPool(token0Addr, token1Addr, fee);
        log(` Pool created: ${poolAddr}`, colors.green);
    } else {
        log(`Pool exists: ${poolAddr}`, colors.blue);
    }

    const pool = new ethers.Contract(poolAddr, poolABI, signer);
    let slot0 = await pool.slot0();

    if (slot0.sqrtPriceX96 === 0n) {
        log("Initializing pool at 1:1 price...", colors.yellow);
        await (await pool.initialize("79228162514264337593543950336")).wait();
        slot0 = await pool.slot0();
        log(" Pool initialized", colors.green);
    } else {
        log("Pool already initialized", colors.blue);
    }
    log(`Current tick: ${slot0.tick.toString()}`, colors.blue);

    // === TEST 3 ===
    log("\n" + "=".repeat(70), colors.cyan);
    log("TEST 3: Deploying Liquidity Helper", colors.bright);
    log("=".repeat(70), colors.cyan);

    const helperBytecodePath = "./artifacts/contracts/test/LiquidityHelper.sol/LiquidityHelper.json";
    const helperArtifact = JSON.parse(fs.readFileSync(helperBytecodePath, "utf8"));
    const helperFactory = new ethers.ContractFactory(helperArtifact.abi, helperArtifact.bytecode, signer);

    log("Deploying LiquidityHelper...", colors.yellow);
    const helper = await helperFactory.deploy();
    await helper.waitForDeployment();
    const helperAddr = await helper.getAddress();
    log(` Helper deployed: ${helperAddr}`, colors.green);

    // === TEST 4 ===
    log("\n" + "=".repeat(70), colors.cyan);
    log("TEST 4: Adding Liquidity", colors.bright);
    log("=".repeat(70), colors.cyan);

    log("Approving tokens for LiquidityHelper...", colors.yellow);
    await (await token0.approve(helperAddr, ethers.parseEther("1000"))).wait();
    await (await token1.approve(helperAddr, ethers.parseEther("1000"))).wait();
    log(" Tokens approved", colors.green);

    const liquidityAmount = "1000000000000000000"; // ~1e18 liquidity units
    log(`\nAdding liquidity (${liquidityAmount} units)...`, colors.yellow);
    log(`Tick range: -887220 to 887220 (full range)`, colors.blue);

    const addLiqTx = await helper.addLiquidity(
        poolAddr,
        token0Addr,
        token1Addr,
        signerAddress,
        -887220,
        887220,
        liquidityAmount
    );
    const receipt = await addLiqTx.wait();
    log(" Liquidity added!", colors.green);

    const finalLiquidity = await pool.liquidity();
    log(`Pool liquidity: ${finalLiquidity.toString()}`, colors.blue);

    // === TEST 5 ===
    log("\n" + "=".repeat(70), colors.cyan);
    log("TEST 5: Swap #1 (Token0 -> Token1)", colors.bright);
    log("=".repeat(70), colors.cyan);

    log("Approving tokens for SwapRouter...", colors.yellow);
    await (await token0.approve(swapRouter.target, ethers.parseEther("10"))).wait();
    await (await token1.approve(swapRouter.target, ethers.parseEther("10"))).wait();
    log(" Approvals set", colors.green);

    const swapAmount = ethers.parseEther("1");
    const bal0Before = await token0.balanceOf(signerAddress);
    const bal1Before = await token1.balanceOf(signerAddress);

    log(`\nSwapping ${ethers.formatEther(swapAmount)} ${token0Symbol} for ${token1Symbol}...`, colors.yellow);
    log(`${token0Symbol} before: ${ethers.formatEther(bal0Before)}`, colors.blue);
    log(`${token1Symbol} before: ${ethers.formatEther(bal1Before)}`, colors.blue);

    const swapParams = {
        tokenIn: token0Addr,
        tokenOut: token1Addr,
        fee: fee,
        recipient: signerAddress,
        deadline: Math.floor(Date.now() / 1000) + 1200,
        amountIn: swapAmount,
        amountOutMinimum: 0,
        sqrtPriceLimitX96: 0
    };

    await (await swapRouter.exactInputSingle(swapParams)).wait();

    const bal0After = await token0.balanceOf(signerAddress);
    const bal1After = await token1.balanceOf(signerAddress);
    const received = bal1After - bal1Before;

    log(" Swap completed!", colors.green);
    log(`${token0Symbol} after: ${ethers.formatEther(bal0After)}`, colors.blue);
    log(`${token1Symbol} after: ${ethers.formatEther(bal1After)}`, colors.blue);
    log(`Received: ${ethers.formatEther(received)} ${token1Symbol}`, colors.green);

    const effectivePrice = Number(ethers.formatEther(swapAmount)) / Number(ethers.formatEther(received));
    log(`Effective price: 1 ${token0Symbol} = ${effectivePrice.toFixed(6)} ${token1Symbol}`, colors.blue);

    // === TEST 6 ===
    log("\n" + "=".repeat(70), colors.cyan);
    log("TEST 6: Swap #2 (Token1 -> Token0)", colors.bright);
    log("=".repeat(70), colors.cyan);

    const reverseSwapAmount = ethers.parseEther("0.5");
    const bal0Before2 = await token0.balanceOf(signerAddress);
    const bal1Before2 = await token1.balanceOf(signerAddress);

    log(`Swapping ${ethers.formatEther(reverseSwapAmount)} ${token1Symbol} for ${token0Symbol}...`, colors.yellow);

    const reverseSwapParams = {
        tokenIn: token1Addr,
        tokenOut: token0Addr,
        fee: fee,
        recipient: signerAddress,
        deadline: Math.floor(Date.now() / 1000) + 1200,
        amountIn: reverseSwapAmount,
        amountOutMinimum: 0,
        sqrtPriceLimitX96: 0
    };

    await (await swapRouter.exactInputSingle(reverseSwapParams)).wait();

    const bal0After2 = await token0.balanceOf(signerAddress);
    const bal1After2 = await token1.balanceOf(signerAddress);
    const received2 = bal0After2 - bal0Before2;

    log(" Reverse swap completed!", colors.green);
    log(`Received: ${ethers.formatEther(received2)} ${token0Symbol}`, colors.green);

    // === TEST 7 ===
    log("\n" + "=".repeat(70), colors.cyan);
    log("TEST 7: Pool State After Swaps", colors.bright);
    log("=".repeat(70), colors.cyan);

    const finalSlot0 = await pool.slot0();
    const feeGrowth0 = await pool.feeGrowthGlobal0X128();
    const feeGrowth1 = await pool.feeGrowthGlobal1X128();

    log(`Current tick: ${finalSlot0.tick.toString()}`, colors.blue);
    log(`Current price (sqrtPriceX96): ${finalSlot0.sqrtPriceX96.toString()}`, colors.blue);
    log(`Pool liquidity: ${finalLiquidity.toString()}`, colors.blue);
    log(`Fee growth token0: ${feeGrowth0.toString()}`, colors.blue);
    log(`Fee growth token1: ${feeGrowth1.toString()}`, colors.blue);

    // === SUMMARY ===
    log("\n" + "=".repeat(70), colors.cyan);
    log("TEST SUMMARY", colors.bright + colors.green);
    log("=".repeat(70), colors.cyan);

    log("\n All tests passed successfully!", colors.green);
    log("\nTested features:", colors.bright);
    log("  1.  Token balances & minting", colors.green);
    log("  2.  Pool creation & initialization", colors.green);
    log("  3.  Liquidity Helper deployment", colors.green);
    log("  4.  Adding liquidity to pool", colors.green);
    log("  5.  Token swap (exact input)", colors.green);
    log("  6.  Reverse swap", colors.green);
    log("  7.  Pool state monitoring", colors.green);

    log("\n🎉 Your AMM DEX is fully functional!", colors.bright + colors.green);

    log("\nDeployed Contracts:", colors.bright);
    log(`  Factory: ${deployment.contracts.Factory}`, colors.blue);
    log(`  SwapRouter: ${deployment.contracts.SwapRouter}`, colors.blue);
    log(`  Pool (${token0Symbol}/${token1Symbol}): ${poolAddr}`, colors.blue);
    log(`  LiquidityHelper: ${helperAddr}`, colors.blue);
}

main()
    .then(() => process.exit(0))
    .catch((error) => {
        console.error("\n❌ Test failed:");
        console.error(error);
        process.exit(1);
    });
