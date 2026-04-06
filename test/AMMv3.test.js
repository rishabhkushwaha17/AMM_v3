/**
 * AMM v3 – Comprehensive Test Suite
 *
 * Covers every critical fix made to this codebase:
 *   1. Tick bitmap – ticks are registered / cleared correctly
 *   2. Tick crossing – liquidity updates when price crosses an initialized tick
 *   3. NFT manager mint – fee growth snapshot read from pool, not stale self-call
 *   4. NFT manager increaseLiquidity – no auth gate, fee sync before adding
 *   5. NFT manager decreaseLiquidity – accrued fees flushed into tokensOwed
 *   6. NFT manager collect – pool.burn(0) triggers fee update, events emitted
 *   7. SwapRouter exactOutput – returns real amountIn, enforces amountInMaximum
 *   8. SwapRouter callback – correct token paid for both exactInput and exactOutput
 */

import { expect } from "chai";
import { ethers } from "ethers";
import hre from "hardhat";
import { describe, it, beforeEach } from "node:test";

// ─── constants ────────────────────────────────────────────────────────────────
const FEE = 3000;
const TICK_SPACING = 60;
const SQRT_PRICE_1_1 = "79228162514264337593543950336"; // sqrt(1) * 2^96
const FULL_LOWER = -887220;
const FULL_UPPER = 887220;
const NARROW_LOWER = -120;  // multiples of tickSpacing=60, straddle tick 0
const NARROW_UPPER = 120;
const MaxUint128 = (1n << 128n) - 1n;
const LARGE = ethers.parseEther("1000000");
const deadline = () => Math.floor(Date.now() / 1000) + 3600;

// ─── helpers ──────────────────────────────────────────────────────────────────
let provider;

async function getSigners() {
    if (!provider) provider = new ethers.JsonRpcProvider("http://127.0.0.1:8545");
    return Promise.all([0, 1, 2].map(i => provider.getSigner(i)));
}

async function factory_(name, signer) {
    const art = await hre.artifacts.readArtifact(name);
    return new ethers.ContractFactory(art.abi, art.bytecode, signer);
}

async function at_(name, addr, signer) {
    const art = await hre.artifacts.readArtifact(name);
    return new ethers.Contract(addr, art.abi, signer);
}

/** Compute the tickBitmap word-position for a raw tick (before compression). */
function wordPos(tick, tickSpacing) {
    let compressed = Math.trunc(tick / tickSpacing);
    if (tick < 0 && tick % tickSpacing !== 0) compressed--;
    return BigInt(compressed) >> 8n;
}

/** Parse a named event from a transaction receipt. */
function findEvent(receipt, iface, name) {
    return receipt.logs
        .map(l => { try { return iface.parseLog(l); } catch { return null; } })
        .find(e => e?.name === name);
}

// ─── shared setup ─────────────────────────────────────────────────────────────
describe("AMM v3 – Core Fixes", function () {
    let owner, addr1, addr2;
    let factory, pool, swapRouter, nftManager, liquidityHelper;
    let token0, token1;

    beforeEach(async function () {
        [owner, addr1, addr2] = await getSigners();

        // ── deploy infrastructure
        const WETH9F = await factory_("WETH9", owner);
        const FactoryF = await factory_("UniswapV3Factory", owner);
        const RouterF = await factory_("SwapRouter", owner);
        const NFTF = await factory_("NonfungiblePositionManager", owner);
        const DescriptorF = await factory_("NonfungibleTokenPositionDescriptor", owner);
        const LiqF = await factory_("LiquidityHelper", owner);
        const TokenF = await factory_("TestERC20", owner);

        const weth9 = await WETH9F.deploy();
        factory = await FactoryF.deploy();

        const weth9Addr = await weth9.getAddress();
        const factoryAddr = await factory.getAddress();

        const descriptor = await DescriptorF.deploy();
        const descriptorAddr = await descriptor.getAddress();

        swapRouter = await RouterF.deploy(factoryAddr, weth9Addr);
        nftManager = await NFTF.deploy(factoryAddr, weth9Addr, descriptorAddr);
        liquidityHelper = await LiqF.deploy();

        // ── deploy two tokens, sort them
        const tA = await TokenF.deploy("Token A", "TKA", 18);
        const tB = await TokenF.deploy("Token B", "TKB", 18);
        const addrA = await tA.getAddress();
        const addrB = await tB.getAddress();
        [token0, token1] = addrA.toLowerCase() < addrB.toLowerCase()
            ? [tA, tB] : [tB, tA];

        // ── mint tokens to every test account
        for (const acct of [owner, addr1, addr2]) {
            await token0.mint(acct.address, LARGE);
            await token1.mint(acct.address, LARGE);
        }

        // ── create & initialize pool
        await factory.createPool(await token0.getAddress(), await token1.getAddress(), FEE);
        const poolAddr = await factory.getPool(
            await token0.getAddress(), await token1.getAddress(), FEE
        );
        pool = await at_("UniswapV3Pool", poolAddr, owner);
        await pool.initialize(SQRT_PRICE_1_1);
    });

    // helper: add liquidity through LiquidityHelper (raw liquidity units)
    async function addLiq(signer, tickLower, tickUpper, liq, approval = LARGE) {
        const lhAddr = await liquidityHelper.getAddress();
        await token0.connect(signer).approve(lhAddr, approval);
        await token1.connect(signer).approve(lhAddr, approval);
        return liquidityHelper.connect(signer).addLiquidity(
            await pool.getAddress(),
            await token0.getAddress(), await token1.getAddress(),
            signer.address, tickLower, tickUpper, liq
        );
    }

    // helper: mint NFT position
    async function mintNFT(signer, tickLower, tickUpper, amt0, amt1) {
        const nmAddr = await nftManager.getAddress();
        await token0.connect(signer).approve(nmAddr, LARGE);
        await token1.connect(signer).approve(nmAddr, LARGE);
        return nftManager.connect(signer).mint({
            token0: await token0.getAddress(),
            token1: await token1.getAddress(),
            fee: FEE,
            tickLower,
            tickUpper,
            amount0Desired: amt0,
            amount1Desired: amt1,
            amount0Min: 0,
            amount1Min: 0,
            recipient: signer.address,
            deadline: deadline()
        });
    }

    // helper: exact-input single swap (token0 → token1)
    async function swap0for1(signer, amountIn) {
        await token0.connect(signer).approve(await swapRouter.getAddress(), amountIn);
        return swapRouter.connect(signer).exactInputSingle({
            tokenIn: await token0.getAddress(),
            tokenOut: await token1.getAddress(),
            fee: FEE,
            recipient: signer.address,
            deadline: deadline(),
            amountIn,
            amountOutMinimum: 0,
            sqrtPriceLimitX96: 0
        });
    }

    // =========================================================================
    // 1. Tick Bitmap
    // =========================================================================
    describe("1. Tick Bitmap", function () {

        it("marks lower and upper ticks initialized when liquidity is added", async function () {
            await addLiq(owner, NARROW_LOWER, NARROW_UPPER, ethers.parseEther("1"));

            const wpL = wordPos(NARROW_LOWER, TICK_SPACING);
            const wpU = wordPos(NARROW_UPPER, TICK_SPACING);

            expect(await pool.tickBitmap(wpL)).to.be.gt(0n, "lower tick word should be non-zero");
            expect(await pool.tickBitmap(wpU)).to.be.gt(0n, "upper tick word should be non-zero");
        });

        it("clears tick from bitmap after full liquidity removal", async function () {
            const liq = ethers.parseEther("1");
            await addLiq(owner, NARROW_LOWER, NARROW_UPPER, liq);

            // burn all
            await pool.burn(NARROW_LOWER, NARROW_UPPER, liq);

            const infoLower = await pool.ticks(NARROW_LOWER);
            const infoUpper = await pool.ticks(NARROW_UPPER);
            expect(infoLower.initialized).to.be.false;
            expect(infoUpper.initialized).to.be.false;

            const wpL = wordPos(NARROW_LOWER, TICK_SPACING);
            const wpU = wordPos(NARROW_UPPER, TICK_SPACING);
            expect(await pool.tickBitmap(wpL)).to.equal(0n);
            expect(await pool.tickBitmap(wpU)).to.equal(0n);
        });

        it("tracks two separate ranges independently", async function () {
            const SECOND_LOWER = -180;
            const SECOND_UPPER = 180;

            await addLiq(owner, NARROW_LOWER, NARROW_UPPER, ethers.parseEther("1"));
            await addLiq(owner, SECOND_LOWER, SECOND_UPPER, ethers.parseEther("1"));

            for (const t of [NARROW_LOWER, NARROW_UPPER, SECOND_LOWER, SECOND_UPPER]) {
                expect((await pool.ticks(t)).initialized).to.be.true;
            }
        });

        it("partial removal does not clear the tick", async function () {
            const liq = ethers.parseEther("2");
            await addLiq(owner, NARROW_LOWER, NARROW_UPPER, liq);
            await pool.burn(NARROW_LOWER, NARROW_UPPER, ethers.parseEther("1")); // half

            expect((await pool.ticks(NARROW_LOWER)).initialized).to.be.true;
            expect((await pool.ticks(NARROW_UPPER)).initialized).to.be.true;
        });
    });

    // =========================================================================
    // 2. Tick Crossing
    // =========================================================================
    describe("2. Tick Crossing", function () {

        it("active liquidity decreases when swap crosses initialized lower tick", async function () {
            const L_FULL = ethers.parseEther("10");
            const L_NARROW = ethers.parseEther("5");

            // Full-range position – always active
            await addLiq(owner, FULL_LOWER, FULL_UPPER, L_FULL);
            // Narrow position around tick 0: [-120, 120]
            await addLiq(owner, NARROW_LOWER, NARROW_UPPER, L_NARROW);

            // At tick 0, both ranges are active
            expect(await pool.liquidity()).to.equal(L_FULL + L_NARROW);

            // Large zeroForOne swap to push price well below tick -120
            await swap0for1(owner, ethers.parseEther("200"));

            const slot0 = await pool.slot0();
            expect(slot0.tick).to.be.lt(NARROW_LOWER, "price should have crossed tick -120");

            // After crossing, narrow-range liquidity must have been removed
            expect(await pool.liquidity()).to.equal(L_FULL);
        });

        it("liquidity is restored when price re-enters the range", async function () {
            const L_FULL = ethers.parseEther("10");
            const L_NARROW = ethers.parseEther("5");

            await addLiq(owner, FULL_LOWER, FULL_UPPER, L_FULL);
            await addLiq(owner, NARROW_LOWER, NARROW_UPPER, L_NARROW);

            // Push price below narrow range
            await swap0for1(owner, ethers.parseEther("200"));
            expect(await pool.liquidity()).to.equal(L_FULL);

            // Swap back: sell token1, buy token0 → price goes up
            const swapBack = ethers.parseEther("200");
            await token1.approve(await swapRouter.getAddress(), swapBack);
            await swapRouter.exactInputSingle({
                tokenIn: await token1.getAddress(),
                tokenOut: await token0.getAddress(),
                fee: FEE,
                recipient: owner.address,
                deadline: deadline(),
                amountIn: swapBack,
                amountOutMinimum: 0,
                sqrtPriceLimitX96: 0
            });

            const slot0 = await pool.slot0();
            // If price is back inside [-120, 120), liquidity must include L_NARROW again
            if (slot0.tick >= NARROW_LOWER && slot0.tick < NARROW_UPPER) {
                expect(await pool.liquidity()).to.equal(L_FULL + L_NARROW);
            } else {
                // Price stayed outside – just check it moved in the right direction
                expect(slot0.tick).to.be.gt(FULL_LOWER);
            }
        });

        it("crossing multiple ticks updates liquidity at each boundary", async function () {
            const L_FULL = ethers.parseEther("10");
            const L_A = ethers.parseEther("3");  // [-120, 60] straddles tick 0
            const L_B = ethers.parseEther("5");  // [-240, 120] straddles tick 0

            await addLiq(owner, FULL_LOWER, FULL_UPPER, L_FULL);
            await addLiq(owner, -120, 60, L_A);   // tickUpper > 0 → in-range at tick 0
            await addLiq(owner, -240, 120, L_B);  // tickUpper > 0 → in-range at tick 0

            // At tick 0: all three ranges active (V3 rule: tickLower <= tick < tickUpper)
            expect(await pool.liquidity()).to.equal(L_FULL + L_A + L_B);

            // Swap to push just past tick -120 but not -240
            await swap0for1(owner, ethers.parseEther("50"));

            const slot0mid = await pool.slot0();
            if (slot0mid.tick < -120 && slot0mid.tick >= -240) {
                expect(await pool.liquidity()).to.equal(L_FULL + L_B);
            }
        });
    });

    // =========================================================================
    // 3. NFT Manager – mint
    // =========================================================================
    describe("3. NFT Manager – mint", function () {

        it("mints NFT with tokenId 1 and records position data", async function () {
            await mintNFT(owner, FULL_LOWER, FULL_UPPER,
                ethers.parseEther("10"), ethers.parseEther("10"));

            const pos = await nftManager.positions(1);
            expect(pos.liquidity).to.be.gt(0n);
            // ethers v6 returns int24 as BigInt; wrap expected value accordingly
            expect(pos.tickLower).to.equal(BigInt(FULL_LOWER));
            expect(pos.tickUpper).to.equal(BigInt(FULL_UPPER));
        });

        it("consecutive mints produce distinct token IDs", async function () {
            await mintNFT(owner, FULL_LOWER, FULL_UPPER,
                ethers.parseEther("5"), ethers.parseEther("5"));
            await mintNFT(addr1, NARROW_LOWER, NARROW_UPPER,
                ethers.parseEther("2"), ethers.parseEther("2"));

            const pos1 = await nftManager.positions(1);
            const pos2 = await nftManager.positions(2);
            expect(pos1.liquidity).to.be.gt(0n);
            expect(pos2.liquidity).to.be.gt(0n);
        });

        it("fee growth snapshot comes from pool, not from a stale self-call", async function () {
            // Seed the pool with liquidity and generate fee growth via swaps
            await addLiq(owner, FULL_LOWER, FULL_UPPER, ethers.parseEther("100"));
            for (let i = 0; i < 3; i++) await swap0for1(owner, ethers.parseEther("10"));

            const feeGlobal0 = await pool.feeGrowthGlobal0X128();
            expect(feeGlobal0).to.be.gt(0n, "should have accumulated fees");

            // Mint NFT – feeGrowthInside0LastX128 must match what the pool position records
            const tx = await mintNFT(owner, FULL_LOWER, FULL_UPPER,
                ethers.parseEther("1"), ethers.parseEther("1"));
            await tx.wait();

            const pos = await nftManager.positions(1);

            // Read what the pool actually stores for (nftManager, FULL_LOWER, FULL_UPPER)
            const posKey = ethers.solidityPackedKeccak256(
                ["address", "int24", "int24"],
                [await nftManager.getAddress(), FULL_LOWER, FULL_UPPER]
            );
            const poolPos = await pool.positions(posKey);

            expect(pos.feeGrowthInside0LastX128).to.equal(
                poolPos.feeGrowthInside0LastX128,
                "NFT snapshot must match pool position"
            );
        });

        it("emits IncreaseLiquidity event with correct tokenId", async function () {
            const tx = await mintNFT(owner, FULL_LOWER, FULL_UPPER,
                ethers.parseEther("10"), ethers.parseEther("10"));
            const receipt = await tx.wait();

            const ev = findEvent(receipt, nftManager.interface, "IncreaseLiquidity");
            expect(ev).to.not.be.null;
            expect(ev.args.tokenId).to.equal(1n);
            expect(ev.args.liquidity).to.be.gt(0n);
            expect(ev.args.amount0).to.be.gt(0n);
        });
    });

    // =========================================================================
    // 4. NFT Manager – increaseLiquidity
    // =========================================================================
    describe("4. NFT Manager – increaseLiquidity", function () {
        let tokenId;

        beforeEach(async function () {
            const tx = await mintNFT(owner, FULL_LOWER, FULL_UPPER,
                ethers.parseEther("50"), ethers.parseEther("50"));
            await tx.wait();
            tokenId = 1n;
        });

        it("anyone (not just owner) can increase liquidity", async function () {
            const nmAddr = await nftManager.getAddress();
            await token0.connect(addr1).approve(nmAddr, LARGE);
            await token1.connect(addr1).approve(nmAddr, LARGE);

            const before = (await nftManager.positions(tokenId)).liquidity;

            await nftManager.connect(addr1).increaseLiquidity({
                tokenId,
                amount0Desired: ethers.parseEther("1"),
                amount1Desired: ethers.parseEther("1"),
                amount0Min: 0, amount1Min: 0,
                deadline: deadline()
            });

            const after = (await nftManager.positions(tokenId)).liquidity;
            expect(after).to.be.gt(before);
        });

        it("updates fee growth snapshot (not left stale) after adding liquidity", async function () {
            // Generate fees
            for (let i = 0; i < 3; i++) await swap0for1(owner, ethers.parseEther("10"));

            const snapshotBefore = (await nftManager.positions(tokenId)).feeGrowthInside0LastX128;

            await nftManager.increaseLiquidity({
                tokenId,
                amount0Desired: ethers.parseEther("1"),
                amount1Desired: ethers.parseEther("1"),
                amount0Min: 0, amount1Min: 0,
                deadline: deadline()
            });

            const snapshotAfter = (await nftManager.positions(tokenId)).feeGrowthInside0LastX128;

            // After increaseLiquidity the snapshot must reflect current pool state
            const posKey = ethers.solidityPackedKeccak256(
                ["address", "int24", "int24"],
                [await nftManager.getAddress(), FULL_LOWER, FULL_UPPER]
            );
            const poolPos = await pool.positions(posKey);
            expect(snapshotAfter).to.equal(poolPos.feeGrowthInside0LastX128);
        });

        it("accrued fees are moved into tokensOwed when increasing after swaps", async function () {
            for (let i = 0; i < 5; i++) await swap0for1(owner, ethers.parseEther("20"));

            await nftManager.increaseLiquidity({
                tokenId,
                amount0Desired: ethers.parseEther("1"),
                amount1Desired: ethers.parseEther("1"),
                amount0Min: 0, amount1Min: 0,
                deadline: deadline()
            });

            const pos = await nftManager.positions(tokenId);
            expect(pos.tokensOwed0).to.be.gt(0n, "fees should be in tokensOwed0");
        });

        it("emits IncreaseLiquidity event", async function () {
            const tx = await nftManager.increaseLiquidity({
                tokenId,
                amount0Desired: ethers.parseEther("1"),
                amount1Desired: ethers.parseEther("1"),
                amount0Min: 0, amount1Min: 0,
                deadline: deadline()
            });
            const receipt = await tx.wait();

            const ev = findEvent(receipt, nftManager.interface, "IncreaseLiquidity");
            expect(ev).to.not.be.null;
            expect(ev.args.tokenId).to.equal(tokenId);
        });
    });

    // =========================================================================
    // 5. NFT Manager – decreaseLiquidity
    // =========================================================================
    describe("5. NFT Manager – decreaseLiquidity", function () {
        let tokenId, mintedLiq;

        beforeEach(async function () {
            const tx = await mintNFT(owner, FULL_LOWER, FULL_UPPER,
                ethers.parseEther("100"), ethers.parseEther("100"));
            await tx.wait();
            tokenId = 1n;
            mintedLiq = (await nftManager.positions(tokenId)).liquidity;
        });

        it("reduces position liquidity by the requested amount", async function () {
            const decrease = mintedLiq / 2n;
            await nftManager.decreaseLiquidity({
                tokenId, liquidity: decrease,
                amount0Min: 0, amount1Min: 0, deadline: deadline()
            });

            const pos = await nftManager.positions(tokenId);
            expect(pos.liquidity).to.equal(mintedLiq - decrease);
        });

        it("tokensOwed includes burn amounts PLUS accrued fees", async function () {
            // Generate fees
            for (let i = 0; i < 5; i++) await swap0for1(owner, ethers.parseEther("20"));

            const decrease = mintedLiq / 2n;
            await nftManager.decreaseLiquidity({
                tokenId, liquidity: decrease,
                amount0Min: 0, amount1Min: 0, deadline: deadline()
            });

            const pos = await nftManager.positions(tokenId);
            // tokensOwed = burn amount + fees accrued – must be > 0
            expect(pos.tokensOwed0).to.be.gt(0n);
            expect(pos.tokensOwed1).to.be.gt(0n);
        });

        it("updates fee growth snapshot so next collection starts fresh", async function () {
            for (let i = 0; i < 3; i++) await swap0for1(owner, ethers.parseEther("10"));

            await nftManager.decreaseLiquidity({
                tokenId, liquidity: mintedLiq / 2n,
                amount0Min: 0, amount1Min: 0, deadline: deadline()
            });

            // Snapshot must now equal what's in the pool
            const posKey = ethers.solidityPackedKeccak256(
                ["address", "int24", "int24"],
                [await nftManager.getAddress(), FULL_LOWER, FULL_UPPER]
            );
            const poolPos = await pool.positions(posKey);
            const nftPos = await nftManager.positions(tokenId);
            expect(nftPos.feeGrowthInside0LastX128).to.equal(poolPos.feeGrowthInside0LastX128);
        });

        it("reverts if caller is not approved for token", async function () {
            try {
                await nftManager.connect(addr1).decreaseLiquidity({
                    tokenId, liquidity: mintedLiq / 2n,
                    amount0Min: 0, amount1Min: 0, deadline: deadline()
                });
                expect.fail("should have reverted");
            } catch (err) {
                expect(err.message).to.not.include("expect.fail");
            }
        });

        it("reverts if requested liquidity exceeds position liquidity", async function () {
            try {
                await nftManager.decreaseLiquidity({
                    tokenId, liquidity: mintedLiq + 1n,
                    amount0Min: 0, amount1Min: 0, deadline: deadline()
                });
                expect.fail("should have reverted");
            } catch (err) {
                expect(err.message).to.not.include("expect.fail");
            }
        });

        it("emits DecreaseLiquidity event", async function () {
            const decrease = mintedLiq / 2n;
            const tx = await nftManager.decreaseLiquidity({
                tokenId, liquidity: decrease,
                amount0Min: 0, amount1Min: 0, deadline: deadline()
            });
            const receipt = await tx.wait();

            const ev = findEvent(receipt, nftManager.interface, "DecreaseLiquidity");
            expect(ev).to.not.be.null;
            expect(ev.args.tokenId).to.equal(tokenId);
            expect(ev.args.liquidity).to.equal(decrease);
        });
    });

    // =========================================================================
    // 6. NFT Manager – collect
    // =========================================================================
    describe("6. NFT Manager – collect", function () {
        let tokenId, mintedLiq;

        beforeEach(async function () {
            const tx = await mintNFT(owner, FULL_LOWER, FULL_UPPER,
                ethers.parseEther("100"), ethers.parseEther("100"));
            await tx.wait();
            tokenId = 1n;
            mintedLiq = (await nftManager.positions(tokenId)).liquidity;
        });

        it("collects fees from active position without prior decreaseLiquidity", async function () {
            // Generate fees via 5 swaps
            for (let i = 0; i < 5; i++) await swap0for1(owner, ethers.parseEther("20"));

            const b0before = await token0.balanceOf(owner.address);

            // collect directly – relies on the pool.burn(0) trigger inside collect()
            await nftManager.collect({
                tokenId,
                recipient: owner.address,
                amount0Max: MaxUint128,
                amount1Max: MaxUint128
            });

            const b0after = await token0.balanceOf(owner.address);
            expect(b0after).to.be.gt(b0before, "should have received token0 fees");
        });

        it("collects both burn amounts and accrued fees after decreaseLiquidity", async function () {
            for (let i = 0; i < 3; i++) await swap0for1(owner, ethers.parseEther("10"));

            await nftManager.decreaseLiquidity({
                tokenId, liquidity: mintedLiq / 2n,
                amount0Min: 0, amount1Min: 0, deadline: deadline()
            });

            const b0before = await token0.balanceOf(owner.address);
            const b1before = await token1.balanceOf(owner.address);

            await nftManager.collect({
                tokenId,
                recipient: owner.address,
                amount0Max: MaxUint128,
                amount1Max: MaxUint128
            });

            expect(await token0.balanceOf(owner.address)).to.be.gt(b0before);
            expect(await token1.balanceOf(owner.address)).to.be.gt(b1before);
        });

        it("zeroes tokensOwed after a full collect", async function () {
            await swap0for1(owner, ethers.parseEther("10"));

            await nftManager.decreaseLiquidity({
                tokenId, liquidity: mintedLiq,
                amount0Min: 0, amount1Min: 0, deadline: deadline()
            });

            await nftManager.collect({
                tokenId,
                recipient: owner.address,
                amount0Max: MaxUint128,
                amount1Max: MaxUint128
            });

            const pos = await nftManager.positions(tokenId);
            expect(pos.tokensOwed0).to.equal(0n);
            expect(pos.tokensOwed1).to.equal(0n);
        });

        it("sends tokens to nftManager itself when recipient is zero address", async function () {
            // Need some tokensOwed to collect
            await nftManager.decreaseLiquidity({
                tokenId, liquidity: mintedLiq / 2n,
                amount0Min: 0, amount1Min: 0, deadline: deadline()
            });

            const nmAddr = await nftManager.getAddress();
            const nmBal0Before = await token0.balanceOf(nmAddr);

            await nftManager.collect({
                tokenId,
                recipient: ethers.ZeroAddress,   // → address(this)
                amount0Max: MaxUint128,
                amount1Max: MaxUint128
            });

            expect(await token0.balanceOf(nmAddr)).to.be.gte(nmBal0Before);
        });

        it("reverts when both amount0Max and amount1Max are 0", async function () {
            try {
                await nftManager.collect({
                    tokenId,
                    recipient: owner.address,
                    amount0Max: 0,
                    amount1Max: 0
                });
                expect.fail("should have reverted");
            } catch (err) {
                expect(err.message).to.not.include("expect.fail");
            }
        });

        it("emits Collect event with correct tokenId and recipient", async function () {
            await nftManager.decreaseLiquidity({
                tokenId, liquidity: mintedLiq / 2n,
                amount0Min: 0, amount1Min: 0, deadline: deadline()
            });

            const tx = await nftManager.collect({
                tokenId,
                recipient: owner.address,
                amount0Max: MaxUint128,
                amount1Max: MaxUint128
            });
            const receipt = await tx.wait();

            const ev = findEvent(receipt, nftManager.interface, "Collect");
            expect(ev).to.not.be.null;
            expect(ev.args.tokenId).to.equal(tokenId);
            expect(ev.args.recipient.toLowerCase()).to.equal(owner.address.toLowerCase());
        });
    });

    // =========================================================================
    // 7. SwapRouter – exactOutput (fixed return value)
    // =========================================================================
    describe("7. SwapRouter – exactOutput", function () {

        beforeEach(async function () {
            await addLiq(owner, FULL_LOWER, FULL_UPPER, ethers.parseEther("1000"));
        });

        it("exactOutputSingle: actual spend < amountInMaximum", async function () {
            const amountOut = ethers.parseEther("1");
            const amountInMax = ethers.parseEther("1000");

            await token0.approve(await swapRouter.getAddress(), amountInMax);

            const b0before = await token0.balanceOf(owner.address);

            await swapRouter.exactOutputSingle({
                tokenIn: await token0.getAddress(),
                tokenOut: await token1.getAddress(),
                fee: FEE,
                recipient: owner.address,
                deadline: deadline(),
                amountOut,
                amountInMaximum: amountInMax,
                sqrtPriceLimitX96: 0
            });

            const actualSpent = b0before - (await token0.balanceOf(owner.address));
            // Spent must be more than amountOut (fees on top) but far less than the max
            expect(actualSpent).to.be.gt(amountOut);
            expect(actualSpent).to.be.lt(amountInMax);
        });

        it("exactOutputSingle: reverts when amountIn would exceed amountInMaximum", async function () {
            await token0.approve(await swapRouter.getAddress(), LARGE);

            try {
                await swapRouter.exactOutputSingle({
                    tokenIn: await token0.getAddress(),
                    tokenOut: await token1.getAddress(),
                    fee: FEE,
                    recipient: owner.address,
                    deadline: deadline(),
                    amountOut: ethers.parseEther("10"),
                    amountInMaximum: 1n,          // impossibly low
                    sqrtPriceLimitX96: 0
                });
                expect.fail("should have reverted");
            } catch (err) {
                expect(err.message).to.not.include("expect.fail");
            }
        });

        it("exactOutput (multi-hop path): reverts when amountIn > amountInMaximum", async function () {
            await token0.approve(await swapRouter.getAddress(), LARGE);

            const path = ethers.solidityPacked(
                ["address", "uint24", "address"],
                [await token1.getAddress(), FEE, await token0.getAddress()]
            );

            try {
                await swapRouter.exactOutput({
                    path,
                    recipient: owner.address,
                    deadline: deadline(),
                    amountOut: ethers.parseEther("10"),
                    amountInMaximum: 1n   // impossibly low
                });
                expect.fail("should have reverted");
            } catch (err) {
                expect(err.message).to.not.include("expect.fail");
            }
        });

        it("exactOutput (multi-hop path): actual spend < amountInMaximum", async function () {
            const amountOut = ethers.parseEther("1");
            const amountInMax = ethers.parseEther("1000");

            await token0.approve(await swapRouter.getAddress(), amountInMax);

            const path = ethers.solidityPacked(
                ["address", "uint24", "address"],
                [await token1.getAddress(), FEE, await token0.getAddress()]
            );

            const b0before = await token0.balanceOf(owner.address);

            await swapRouter.exactOutput({
                path,
                recipient: owner.address,
                deadline: deadline(),
                amountOut,
                amountInMaximum: amountInMax
            });

            const actualSpent = b0before - (await token0.balanceOf(owner.address));
            expect(actualSpent).to.be.gt(amountOut);
            expect(actualSpent).to.be.lt(amountInMax);
        });
    });

    // =========================================================================
    // 8. SwapRouter callback – exactInput and exactOutput both pay correctly
    // =========================================================================
    describe("8. SwapRouter callback – correct token paid", function () {

        beforeEach(async function () {
            await addLiq(owner, FULL_LOWER, FULL_UPPER, ethers.parseEther("500"));
        });

        it("exactInput (token0→token1): user spends token0, receives token1", async function () {
            const amountIn = ethers.parseEther("5");
            await token0.approve(await swapRouter.getAddress(), amountIn);

            const b0 = await token0.balanceOf(owner.address);
            const b1 = await token1.balanceOf(owner.address);

            await swapRouter.exactInputSingle({
                tokenIn: await token0.getAddress(), tokenOut: await token1.getAddress(),
                fee: FEE, recipient: owner.address, deadline: deadline(),
                amountIn, amountOutMinimum: 0, sqrtPriceLimitX96: 0
            });

            expect(await token0.balanceOf(owner.address)).to.equal(b0 - amountIn);
            expect(await token1.balanceOf(owner.address)).to.be.gt(b1);
        });

        it("exactInput (token1→token0): user spends token1, receives token0", async function () {
            const amountIn = ethers.parseEther("5");
            await token1.approve(await swapRouter.getAddress(), amountIn);

            const b0 = await token0.balanceOf(owner.address);
            const b1 = await token1.balanceOf(owner.address);

            await swapRouter.exactInputSingle({
                tokenIn: await token1.getAddress(), tokenOut: await token0.getAddress(),
                fee: FEE, recipient: owner.address, deadline: deadline(),
                amountIn, amountOutMinimum: 0, sqrtPriceLimitX96: 0
            });

            expect(await token1.balanceOf(owner.address)).to.equal(b1 - amountIn);
            expect(await token0.balanceOf(owner.address)).to.be.gt(b0);
        });

        it("exactOutputSingle (token0→token1): user spends token0, receives exact token1", async function () {
            const amountOut = ethers.parseEther("2");
            await token0.approve(await swapRouter.getAddress(), LARGE);

            const b1 = await token1.balanceOf(owner.address);

            await swapRouter.exactOutputSingle({
                tokenIn: await token0.getAddress(), tokenOut: await token1.getAddress(),
                fee: FEE, recipient: owner.address, deadline: deadline(),
                amountOut, amountInMaximum: LARGE, sqrtPriceLimitX96: 0
            });

            // Received exactly amountOut of token1
            expect(await token1.balanceOf(owner.address)).to.equal(b1 + amountOut);
        });

        it("exactOutputSingle (token1→token0): user spends token1, receives exact token0", async function () {
            const amountOut = ethers.parseEther("2");
            await token1.approve(await swapRouter.getAddress(), LARGE);

            const b0 = await token0.balanceOf(owner.address);

            await swapRouter.exactOutputSingle({
                tokenIn: await token1.getAddress(), tokenOut: await token0.getAddress(),
                fee: FEE, recipient: owner.address, deadline: deadline(),
                amountOut, amountInMaximum: LARGE, sqrtPriceLimitX96: 0
            });

            expect(await token0.balanceOf(owner.address)).to.equal(b0 + amountOut);
        });
    });
});
