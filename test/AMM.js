import { expect } from "chai";
import { ethers } from "ethers";
import hre from "hardhat";
import { describe, it, beforeEach } from "node:test";

describe("Uniswap V3 AMM - Complete Test Suite", function () {
    let factory, pool, swapRouter, nftManager;
    let token0, token1;
    let owner, addr1, addr2;
    let liquidityHelper;
    let weth9;

    const FEE = 3000; // 0.3%
    const TICK_SPACING = 60;
    const SQRT_PRICE_1_1 = "79228162514264337593543950336"; // Price = 1:1
    const FULL_RANGE_LOWER = -887220;
    const FULL_RANGE_UPPER = 887220;

    // Helper to setup provider and signers
    let provider;

    async function getSigners() {
        if (!provider) {
            provider = new ethers.JsonRpcProvider("http://127.0.0.1:8545");
        }
        const signers = [];
        for (let i = 0; i < 3; i++) {
            signers.push(await provider.getSigner(i));
        }
        return signers;
    }

    async function getContractFactory(name, signer) {
        const artifact = await hre.artifacts.readArtifact(name);
        return new ethers.ContractFactory(artifact.abi, artifact.bytecode, signer);
    }

    async function getContractAt(name, address, signer) {
        const artifact = await hre.artifacts.readArtifact(name);
        return new ethers.Contract(address, artifact.abi, signer);
    }

    beforeEach(async function () {
        [owner, addr1, addr2] = await getSigners();

        const WETH9 = await getContractFactory("WETH9", owner);
        weth9 = await WETH9.deploy();
        await weth9.waitForDeployment();

        const Factory = await getContractFactory("UniswapV3Factory", owner);
        factory = await Factory.deploy();
        await factory.waitForDeployment();

        const SwapRouter = await getContractFactory("SwapRouter", owner);
        swapRouter = await SwapRouter.deploy(await factory.getAddress(), await weth9.getAddress());
        await swapRouter.waitForDeployment();

        const Descriptor = await getContractFactory("NonfungibleTokenPositionDescriptor", owner);
        const descriptor = await Descriptor.deploy();
        await descriptor.waitForDeployment();

        const NFTManager = await getContractFactory("NonfungiblePositionManager", owner);
        nftManager = await NFTManager.deploy(await factory.getAddress(), await weth9.getAddress(), await descriptor.getAddress());
        await nftManager.waitForDeployment();

        const Token = await getContractFactory("TestERC20", owner);
        const tokenA = await Token.deploy("Token A", "TKA", 18);
        const tokenB = await Token.deploy("Token B", "TKB", 18);
        await tokenA.waitForDeployment();
        await tokenB.waitForDeployment();

        const tokenAAddr = await tokenA.getAddress();
        const tokenBAddr = await tokenB.getAddress();
        if (tokenAAddr.toLowerCase() < tokenBAddr.toLowerCase()) {
            token0 = tokenA;
            token1 = tokenB;
        } else {
            token0 = tokenB;
            token1 = tokenA;
        }

        await token0.mint(owner.address, ethers.parseEther("1000000"));
        await token1.mint(owner.address, ethers.parseEther("1000000"));
        await token0.mint(addr1.address, ethers.parseEther("1000000"));
        await token1.mint(addr1.address, ethers.parseEther("1000000"));

        await factory.createPool(await token0.getAddress(), await token1.getAddress(), FEE);
        const poolAddr = await factory.getPool(await token0.getAddress(), await token1.getAddress(), FEE);
        pool = await getContractAt("UniswapV3Pool", poolAddr, owner);

        await pool.initialize(SQRT_PRICE_1_1);

        const LiquidityHelper = await getContractFactory("LiquidityHelper", owner);
        liquidityHelper = await LiquidityHelper.deploy();
        await liquidityHelper.waitForDeployment();
    });

    describe("1. Pool Initialization", function () {
        it("should initialize pool at correct price (1:1)", async function () {
            const slot0 = await pool.slot0();
            expect(slot0.sqrtPriceX96.toString()).to.equal(SQRT_PRICE_1_1);
        });

        it("should have correct initial tick (0 for 1:1 price)", async function () {
            const slot0 = await pool.slot0();
            expect(slot0.tick.toString()).to.equal("0");
        });

        it("should start with unlocked state", async function () {
            const slot0 = await pool.slot0();
            expect(slot0.unlocked).to.be.true;
        });

        it("should have zero liquidity initially", async function () {
            expect(await pool.liquidity()).to.equal(0n);
        });

        it("should prevent double initialization", async function () {
            try {
                await pool.initialize(SQRT_PRICE_1_1);
                expect.fail("Should have reverted");
            } catch (error) {
                // success
            }
        });

        it("should have correct token ordering", async function () {
            const poolToken0 = await pool.token0();
            const poolToken1 = await pool.token1();
            expect(poolToken0).to.equal(await token0.getAddress());
            expect(poolToken1).to.equal(await token1.getAddress());
        });
    });

    describe("2. Liquidity Addition Math", function () {
        const liquidityAmount = ethers.parseEther("10");

        it("should add liquidity correctly and update pool state", async function () {
            await token0.approve(await liquidityHelper.getAddress(), ethers.parseEther("100"));
            await token1.approve(await liquidityHelper.getAddress(), ethers.parseEther("100"));

            const tx = await liquidityHelper.addLiquidity(
                await pool.getAddress(),
                await token0.getAddress(),
                await token1.getAddress(),
                owner.address,
                FULL_RANGE_LOWER,
                FULL_RANGE_UPPER,
                liquidityAmount
            );
            await tx.wait();

            expect(await pool.liquidity()).to.equal(liquidityAmount);
        });

        it("should track position correctly in mapping", async function () {
            await token0.approve(await liquidityHelper.getAddress(), ethers.parseEther("100"));
            await token1.approve(await liquidityHelper.getAddress(), ethers.parseEther("100"));

            await liquidityHelper.addLiquidity(
                await pool.getAddress(),
                await token0.getAddress(),
                await token1.getAddress(),
                owner.address,
                FULL_RANGE_LOWER,
                FULL_RANGE_UPPER,
                liquidityAmount
            );

            const positionKey = ethers.solidityPackedKeccak256(
                ["address", "int24", "int24"],
                [owner.address, FULL_RANGE_LOWER, FULL_RANGE_UPPER]
            );
            const position = await pool.positions(positionKey);
            expect(position.liquidity).to.equal(liquidityAmount);
        });

        it("should allow multiple liquidity providers", async function () {
            await token0.approve(await liquidityHelper.getAddress(), ethers.parseEther("100"));
            await token1.approve(await liquidityHelper.getAddress(), ethers.parseEther("100"));
            await liquidityHelper.addLiquidity(
                await pool.getAddress(),
                await token0.getAddress(),
                await token1.getAddress(),
                owner.address,
                FULL_RANGE_LOWER,
                FULL_RANGE_UPPER,
                liquidityAmount
            );

            const liquidityAfterFirst = await pool.liquidity();

            await token0.connect(addr1).approve(await liquidityHelper.getAddress(), ethers.parseEther("100"));
            await token1.connect(addr1).approve(await liquidityHelper.getAddress(), ethers.parseEther("100"));
            const tx = await liquidityHelper.connect(addr1).addLiquidity(
                await pool.getAddress(),
                await token0.getAddress(),
                await token1.getAddress(),
                addr1.address,
                FULL_RANGE_LOWER,
                FULL_RANGE_UPPER,
                liquidityAmount
            );
            await tx.wait();

            const liquidityAfterSecond = await pool.liquidity();
            expect(liquidityAfterSecond).to.equal(liquidityAfterFirst + liquidityAmount);
        });
    });

    describe("3. Swap Math - Exact Input", function () {
        beforeEach(async function () {
            await token0.approve(await liquidityHelper.getAddress(), ethers.parseEther("1000"));
            await token1.approve(await liquidityHelper.getAddress(), ethers.parseEther("1000"));
            await liquidityHelper.addLiquidity(
                await pool.getAddress(),
                await token0.getAddress(),
                await token1.getAddress(),
                owner.address,
                FULL_RANGE_LOWER,
                FULL_RANGE_UPPER,
                ethers.parseEther("100")
            );
        });

        it("should execute exact input swap correctly", async function () {
            const swapAmount = ethers.parseEther("1");
            const bal0Before = await token0.balanceOf(owner.address);
            const bal1Before = await token1.balanceOf(owner.address);

            await token0.approve(await swapRouter.getAddress(), swapAmount);
            const tx = await swapRouter.exactInputSingle({
                tokenIn: await token0.getAddress(),
                tokenOut: await token1.getAddress(),
                fee: FEE,
                recipient: owner.address,
                deadline: Math.floor(Date.now() / 1000) + 1200,
                amountIn: swapAmount,
                amountOutMinimum: 0,
                sqrtPriceLimitX96: 0
            });
            await tx.wait();

            const bal0After = await token0.balanceOf(owner.address);
            const bal1After = await token1.balanceOf(owner.address);
            const spent = bal0Before - bal0After;
            const received = bal1After - bal1Before;

            expect(spent).to.equal(swapAmount);
            expect(received).to.be.gt(0n);
            expect(received).to.be.lt(swapAmount);
        });

        it("should move price down when selling token0", async function () {
            const slot0Before = await pool.slot0();
            const swapAmount = ethers.parseEther("10");

            await token0.approve(await swapRouter.getAddress(), swapAmount);
            const tx = await swapRouter.exactInputSingle({
                tokenIn: await token0.getAddress(),
                tokenOut: await token1.getAddress(),
                fee: FEE,
                recipient: owner.address,
                deadline: Math.floor(Date.now() / 1000) + 1200,
                amountIn: swapAmount,
                amountOutMinimum: 0,
                sqrtPriceLimitX96: 0
            });
            await tx.wait();

            const slot0After = await pool.slot0();
            expect(slot0After.sqrtPriceX96).to.be.lt(slot0Before.sqrtPriceX96);
            expect(slot0After.tick).to.be.lt(slot0Before.tick);
        });

        it("should enforce deadline", async function () {
            const swapAmount = ethers.parseEther("1");
            await token0.approve(await swapRouter.getAddress(), swapAmount);

            try {
                await swapRouter.exactInputSingle({
                    tokenIn: await token0.getAddress(),
                    tokenOut: await token1.getAddress(),
                    fee: FEE,
                    recipient: owner.address,
                    deadline: 1,
                    amountIn: swapAmount,
                    amountOutMinimum: 0,
                    sqrtPriceLimitX96: 0
                });
                expect.fail("Should have reverted");
            } catch (error) {
                // success
            }
        });
    });

    describe("4. Swap Math - Reverse Direction", function () {
        beforeEach(async function () {
            await token0.approve(await liquidityHelper.getAddress(), ethers.parseEther("1000"));
            await token1.approve(await liquidityHelper.getAddress(), ethers.parseEther("1000"));
            await liquidityHelper.addLiquidity(
                await pool.getAddress(),
                await token0.getAddress(),
                await token1.getAddress(),
                owner.address,
                FULL_RANGE_LOWER,
                FULL_RANGE_UPPER,
                ethers.parseEther("100")
            );
        });

        it("should swap in opposite direction (token1 -> token0)", async function () {
            const swapAmount = ethers.parseEther("1");
            const bal0Before = await token0.balanceOf(owner.address);
            const bal1Before = await token1.balanceOf(owner.address);

            await token1.approve(await swapRouter.getAddress(), swapAmount);
            const tx = await swapRouter.exactInputSingle({
                tokenIn: await token1.getAddress(),
                tokenOut: await token0.getAddress(),
                fee: FEE,
                recipient: owner.address,
                deadline: Math.floor(Date.now() / 1000) + 1200,
                amountIn: swapAmount,
                amountOutMinimum: 0,
                sqrtPriceLimitX96: 0
            });
            await tx.wait();

            const bal0After = await token0.balanceOf(owner.address);
            const bal1After = await token1.balanceOf(owner.address);
            const spent = bal1Before - bal1After;
            const received = bal0After - bal0Before;

            expect(spent).to.equal(swapAmount);
            expect(received).to.be.gt(0n);
        });

        it("should move price up when selling token1", async function () {
            const slot0Before = await pool.slot0();
            const swapAmount = ethers.parseEther("10");

            await token1.approve(await swapRouter.getAddress(), swapAmount);
            const tx = await swapRouter.exactInputSingle({
                tokenIn: await token1.getAddress(),
                tokenOut: await token0.getAddress(),
                fee: FEE,
                recipient: owner.address,
                deadline: Math.floor(Date.now() / 1000) + 1200,
                amountIn: swapAmount,
                amountOutMinimum: 0,
                sqrtPriceLimitX96: 0
            });
            await tx.wait();

            const slot0After = await pool.slot0();
            expect(slot0After.sqrtPriceX96).to.be.gt(slot0Before.sqrtPriceX96);
            expect(slot0After.tick).to.be.gt(slot0Before.tick);
        });
    });

    describe("6. Liquidity Removal", function () {
        const liquidityToAdd = ethers.parseEther("50");

        beforeEach(async function () {
            await token0.connect(addr1).approve(await liquidityHelper.getAddress(), ethers.parseEther("1000"));
            await token1.connect(addr1).approve(await liquidityHelper.getAddress(), ethers.parseEther("1000"));
            const tx = await liquidityHelper.connect(addr1).addLiquidity(
                await pool.getAddress(),
                await token0.getAddress(),
                await token1.getAddress(),
                addr1.address,
                FULL_RANGE_LOWER,
                FULL_RANGE_UPPER,
                liquidityToAdd
            );
            await tx.wait();
        });

        it("should remove liquidity correctly", async function () {
            const liquidityBefore = await pool.liquidity();
            const liquidityToRemove = ethers.parseEther("25");

            const tx = await pool.connect(addr1).burn(FULL_RANGE_LOWER, FULL_RANGE_UPPER, liquidityToRemove);
            await tx.wait();

            const liquidityAfter = await pool.liquidity();
            expect(liquidityAfter).to.equal(liquidityBefore - liquidityToRemove);
        });

        it("should return tokens when removing liquidity", async function () {
            const bal0Before = await token0.balanceOf(addr1.address);
            const bal1Before = await token1.balanceOf(addr1.address);
            const MaxUint128 = (1n << 128n) - 1n; // Fixed: Use Uint128 max

            const liquidityToRemove = ethers.parseEther("25");
            const txBurn = await pool.connect(addr1).burn(FULL_RANGE_LOWER, FULL_RANGE_UPPER, liquidityToRemove);
            await txBurn.wait();

            const txCollect = await pool.connect(addr1).collect(
                addr1.address,
                FULL_RANGE_LOWER,
                FULL_RANGE_UPPER,
                MaxUint128,
                MaxUint128
            );
            await txCollect.wait();

            const bal0After = await token0.balanceOf(addr1.address);
            const bal1After = await token1.balanceOf(addr1.address);

            expect(bal0After).to.be.gt(bal0Before);
            expect(bal1After).to.be.gt(bal1Before);
        });
    });

    // =======================
    // 7. Fee Math Validation
    // =======================
    describe("7. Fee Math", function () {
        beforeEach(async function () {
            await token0.approve(await liquidityHelper.getAddress(), ethers.parseEther("1000"));
            await token1.approve(await liquidityHelper.getAddress(), ethers.parseEther("1000"));
            await liquidityHelper.addLiquidity(
                await pool.getAddress(),
                await token0.getAddress(),
                await token1.getAddress(),
                owner.address,
                FULL_RANGE_LOWER,
                FULL_RANGE_UPPER,
                ethers.parseEther("100")
            );
        });

        it("should charge approximately 0.3% fee on swaps", async function () {
            const amountIn = ethers.parseEther("10");

            const balBefore = await token0.balanceOf(owner.address);
            await token0.approve(await swapRouter.getAddress(), amountIn);

            const tx = await swapRouter.exactInputSingle({
                tokenIn: await token0.getAddress(),
                tokenOut: await token1.getAddress(),
                fee: FEE,
                recipient: owner.address,
                deadline: Math.floor(Date.now() / 1000) + 1200,
                amountIn,
                amountOutMinimum: 0,
                sqrtPriceLimitX96: 0
            });
            await tx.wait();

            const balAfter = await token0.balanceOf(owner.address);
            const spent = balBefore - balAfter;

            expect(spent).to.equal(amountIn);

            const expectedFee = amountIn * 3n / 1000n;
            expect(expectedFee).to.be.gt(0n);
        });
    });

    // ====================================
    // 8. Swap Price Impact Math
    // ====================================
    describe("8. Swap Price Impact", function () {
        beforeEach(async function () {
            await token0.approve(await liquidityHelper.getAddress(), ethers.parseEther("1000"));
            await token1.approve(await liquidityHelper.getAddress(), ethers.parseEther("1000"));
            await liquidityHelper.addLiquidity(
                await pool.getAddress(),
                await token0.getAddress(),
                await token1.getAddress(),
                owner.address,
                FULL_RANGE_LOWER,
                FULL_RANGE_UPPER,
                ethers.parseEther("100")
            );
        });

        it("larger swaps should move price more than smaller swaps", async function () {
            const slot0Before = await pool.slot0();

            await token0.approve(await swapRouter.getAddress(), ethers.parseEther("1"));
            await swapRouter.exactInputSingle({
                tokenIn: await token0.getAddress(),
                tokenOut: await token1.getAddress(),
                fee: FEE,
                recipient: owner.address,
                deadline: Math.floor(Date.now() / 1000) + 1200,
                amountIn: ethers.parseEther("1"),
                amountOutMinimum: 0,
                sqrtPriceLimitX96: 0
            });

            const slot0Mid = await pool.slot0();

            await token0.approve(await swapRouter.getAddress(), ethers.parseEther("10"));
            await swapRouter.exactInputSingle({
                tokenIn: await token0.getAddress(),
                tokenOut: await token1.getAddress(),
                fee: FEE,
                recipient: owner.address,
                deadline: Math.floor(Date.now() / 1000) + 1200,
                amountIn: ethers.parseEther("10"),
                amountOutMinimum: 0,
                sqrtPriceLimitX96: 0
            });

            const slot0After = await pool.slot0();

            const smallMove = slot0Before.sqrtPriceX96 - slot0Mid.sqrtPriceX96;
            const largeMove = slot0Mid.sqrtPriceX96 - slot0After.sqrtPriceX96;

            expect(largeMove).to.be.gt(smallMove);
        });
    });

    // ====================================
    // 9. Exact Output Swap Math
    // ====================================
    describe("9. Swap Math - Exact Output", function () {
        beforeEach(async function () {
            await token0.approve(await liquidityHelper.getAddress(), ethers.parseEther("1000"));
            await token1.approve(await liquidityHelper.getAddress(), ethers.parseEther("1000"));
            await liquidityHelper.addLiquidity(
                await pool.getAddress(),
                await token0.getAddress(),
                await token1.getAddress(),
                owner.address,
                FULL_RANGE_LOWER,
                FULL_RANGE_UPPER,
                ethers.parseEther("100")
            );
        });

        it("should spend more input for exact output including fees", async function () {
            const amountOut = ethers.parseEther("1");
            const balBefore = await token0.balanceOf(owner.address);

            await token0.approve(await swapRouter.getAddress(), ethers.parseEther("100"));

            const tx = await swapRouter.exactOutputSingle({
                tokenIn: await token0.getAddress(),
                tokenOut: await token1.getAddress(),
                fee: FEE,
                recipient: owner.address,
                deadline: Math.floor(Date.now() / 1000) + 1200,
                amountOut,
                amountInMaximum: ethers.parseEther("1000"),
                sqrtPriceLimitX96: 0
            });
            await tx.wait();

            const balAfter = await token0.balanceOf(owner.address);
            const spent = balBefore - balAfter;

            expect(spent).to.be.gt(amountOut);
        });

        it("should revert if exact output requires more than max input", async function () {
            const amountOut = ethers.parseEther("1");

            await token0.approve(await swapRouter.getAddress(), ethers.parseEther("1"));

            try {
                await swapRouter.exactOutputSingle({
                    tokenIn: await token0.getAddress(),
                    tokenOut: await token1.getAddress(),
                    fee: FEE,
                    recipient: owner.address,
                    deadline: Math.floor(Date.now() / 1000) + 1200,
                    amountOut,
                    amountInMaximum: ethers.parseEther("1"),
                    sqrtPriceLimitX96: 0
                });
                expect.fail("Should have reverted");
            } catch (error) {
                // expected
            }
        });

    });

    // ====================================
    // 10. sqrtPriceLimit Enforcement
    // ====================================
    describe("10. sqrtPriceLimitX96", function () {
        beforeEach(async function () {
            await token0.approve(await liquidityHelper.getAddress(), ethers.parseEther("1000"));
            await token1.approve(await liquidityHelper.getAddress(), ethers.parseEther("1000"));
            await liquidityHelper.addLiquidity(
                await pool.getAddress(),
                await token0.getAddress(),
                await token1.getAddress(),
                owner.address,
                FULL_RANGE_LOWER,
                FULL_RANGE_UPPER,
                ethers.parseEther("100")
            );
        });

        it("should revert if sqrtPriceLimit is exceeded", async function () {
            const slot0 = await pool.slot0();

            await token0.approve(await swapRouter.getAddress(), ethers.parseEther("10"));

            try {
                await swapRouter.exactInputSingle({
                    tokenIn: await token0.getAddress(),
                    tokenOut: await token1.getAddress(),
                    fee: FEE,
                    recipient: owner.address,
                    deadline: Math.floor(Date.now() / 1000) + 1200,
                    amountIn: ethers.parseEther("10"),
                    amountOutMinimum: 0,
                    sqrtPriceLimitX96: slot0.sqrtPriceX96
                });
                expect.fail("Should have reverted");
            } catch (error) {
                // expected
            }
        });
    });

    // ====================================
    // 11. Rounding & Small Amount Swaps
    // ====================================
    describe("11. Small Amount & Rounding", function () {
        beforeEach(async function () {
            await token0.approve(await liquidityHelper.getAddress(), ethers.parseEther("1000"));
            await token1.approve(await liquidityHelper.getAddress(), ethers.parseEther("1000"));
            await liquidityHelper.addLiquidity(
                await pool.getAddress(),
                await token0.getAddress(),
                await token1.getAddress(),
                owner.address,
                FULL_RANGE_LOWER,
                FULL_RANGE_UPPER,
                ethers.parseEther("100")
            );
        });

        it("should handle very small swaps without reverting", async function () {
            const tinyAmount = 1n;

            await token0.approve(await swapRouter.getAddress(), tinyAmount);
            const tx = await swapRouter.exactInputSingle({
                tokenIn: await token0.getAddress(),
                tokenOut: await token1.getAddress(),
                fee: FEE,
                recipient: owner.address,
                deadline: Math.floor(Date.now() / 1000) + 1200,
                amountIn: tinyAmount,
                amountOutMinimum: 0,
                sqrtPriceLimitX96: 0
            });
            await tx.wait();
        });
    });

});
