# Frontend Integration Guide

## Installation

```bash
npm install ethers@^6.0.0
```

## Contract ABIs

After compilation, ABIs are available in `artifacts/contracts/`:

```javascript
import FactoryABI from './artifacts/contracts/core/UniswapV3Factory.sol/UniswapV3Factory.json';
import PoolABI from './artifacts/contracts/core/UniswapV3Pool.sol/UniswapV3Pool.json';
import SwapRouterABI from './artifacts/contracts/periphery/SwapRouter.sol/SwapRouter.json';
import PositionManagerABI from './artifacts/contracts/periphery/NonfungiblePositionManager.sol/NonfungiblePositionManager.json';
```

## Complete Integration Example

### 1. Setup Provider and Signer

```javascript
import { ethers } from 'ethers';
import deployment from './deployments/latest.json';

// Connect to MetaMask
const provider = new ethers.BrowserProvider(window.ethereum);
const signer = await provider.getSigner();
const address = await signer.getAddress();

console.log("Connected:", address);
```

### 2. Create Contract Instances

```javascript
const factory = new ethers.Contract(
  deployment.contracts.Factory,
  FactoryABI.abi,
  signer
);

const swapRouter = new ethers.Contract(
  deployment.contracts.SwapRouter,
  SwapRouterABI.abi,
  signer
);

const positionManager = new ethers.Contract(
  deployment.contracts.NonfungiblePositionManager,
  PositionManagerABI.abi,
  signer
);
```

### 3. Token Approval

```javascript
async function approveToken(tokenAddress, spenderAddress, amount) {
  const token = new ethers.Contract(
    tokenAddress,
    ['function approve(address spender, uint256 amount) returns (bool)'],
    signer
  );
  
  const tx = await token.approve(spenderAddress, amount);
  await tx.wait();
  console.log("Token approved!");
}

// Approve for swapping
await approveToken(
  tokenAAddress,
  deployment.contracts.SwapRouter,
  ethers.parseEther("100")
);

// Approve for adding liquidity
await approveToken(
  tokenAAddress,
  deployment.contracts.NonfungiblePositionManager,
  ethers.parseEther("100")
);
```

### 4. Create and Initialize Pool

```javascript
async function createPool(tokenA, tokenB, fee = 3000) {
  // Create pool
  const tx = await factory.createPool(tokenA, tokenB, fee);
  const receipt = await tx.wait();
  
  // Get pool address from event
  const event = receipt.logs.find(log => {
    try {
      return factory.interface.parseLog(log).name === 'PoolCreated';
    } catch {
      return false;
    }
  });
  
  const poolAddress = factory.interface.parseLog(event).args.pool;
  console.log("Pool created at:", poolAddress);
  
  // Initialize pool at 1:1 price
  const pool = new ethers.Contract(
    poolAddress,
    PoolABI.abi,
    signer
  );
  
  // sqrt(1) * 2^96
  const sqrtPriceX96 = "79228162514264337593543950336";
  await pool.initialize(sqrtPriceX96);
  
  return poolAddress;
}
```

### 5. Add Liquidity

```javascript
async function addLiquidity(token0, token1, amount0, amount1) {
  const deadline = Math.floor(Date.now() / 1000) + 60 * 20; // 20 minutes
  
  // Full range liquidity: tick range covers all possible prices
  const minTick = -887220;
  const maxTick = 887220;
  
  const params = {
    token0: token0,
    token1: token1,
    fee: 3000, // 0.3%
    tickLower: minTick,
    tickUpper: maxTick,
    amount0Desired: ethers.parseEther(amount0),
    amount1Desired: ethers.parseEther(amount1),
    amount0Min: 0, // For demo; use slippage in production
    amount1Min: 0,
    recipient: await signer.getAddress(),
    deadline: deadline
  };
  
  const tx = await positionManager.mint(params);
  const receipt = await tx.wait();
  
  console.log("Liquidity added! NFT Token ID:", receipt.logs[0].args.tokenId);
  return receipt;
}
```

### 6. Swap Tokens

```javascript
async function swapExactInputSingle(tokenIn, tokenOut, amountIn) {
  const deadline = Math.floor(Date.now() / 1000) + 60 * 20;
  
  const params = {
    tokenIn: tokenIn,
    tokenOut: tokenOut,
    fee: 3000,
    recipient: await signer.getAddress(),
    deadline: deadline,
    amountIn: ethers.parseEther(amountIn),
    amountOutMinimum: 0, // For demo; calculate based on slippage in production
    sqrtPriceLimitX96: 0 // No price limit
  };
  
  const tx = await swapRouter.exactInputSingle(params);
  const receipt = await tx.wait();
  
  console.log("Swap completed!");
  return receipt;
}
```

### 7. Multi-Hop Swap

```javascript
async function swapMultiHop(path, amountIn) {
  // Path format: token0 + fee + token1 + fee + token2
  // Example: tokenA -> tokenB -> tokenC
  const encodedPath = ethers.solidityPacked(
    ['address', 'uint24', 'address', 'uint24', 'address'],
    [tokenA, 3000, tokenB, 3000, tokenC]
  );
  
  const params = {
    path: encodedPath,
    recipient: await signer.getAddress(),
    deadline: Math.floor(Date.now() / 1000) + 60 * 20,
    amountIn: ethers.parseEther(amountIn),
    amountOutMinimum: 0
  };
  
  const tx = await swapRouter.exactInput(params);
  await tx.wait();
  
  console.log("Multi-hop swap completed!");
}
```

### 8. Get Quote (Estimate Output)

```javascript
async function getQuote(poolAddress, amountIn, zeroForOne) {
  const pool = new ethers.Contract(poolAddress, PoolABI.abi, provider);
  
  // Get current state
  const [sqrtPriceX96, tick] = await pool.slot0();
  const liquidity = await pool.liquidity();
  
  // Calculate expected output (simplified - use libraries for production)
  const currentPrice = (Number(sqrtPriceX96) / 2**96) ** 2;
  
  if (zeroForOne) {
    // Selling token0 for token1
    return amountIn * currentPrice * 0.997; // Subtract 0.3% fee
  } else {
    // Selling token1 for token0
    return amountIn / currentPrice * 0.997;
  }
}
```

### 9. Remove Liquidity

```javascript
async function removeLiquidity(tokenId, liquidityPercent = 100) {
  // Get position info
  const position = await positionManager.positions(tokenId);
  
  const liquidityToRemove = position.liquidity * BigInt(liquidityPercent) / 100n;
  
  const params = {
    tokenId: tokenId,
    liquidity: liquidityToRemove,
    amount0Min: 0,
    amount1Min: 0,
    deadline: Math.floor(Date.now() / 1000) + 60 * 20
  };
  
  const tx = await positionManager.decreaseLiquidity(params);
  await tx.wait();
  
  console.log("Liquidity removed!");
}
```

### 10. Collect Fees

```javascript
async function collectFees(tokenId) {
  const params = {
    tokenId: tokenId,
    recipient: await signer.getAddress(),
    amount0Max: ethers.MaxUint256,
    amount1Max: ethers.MaxUint256
  };
  
  const tx = await positionManager.collect(params);
  const receipt = await tx.wait();
  
  console.log("Fees collected!");
  return receipt;
}
```

## React Component Example

```javascript
import { useState, useEffect } from 'react';
import { ethers } from 'ethers';

function SwapComponent() {
  const [amountIn, setAmountIn] = useState('');
  const [amountOut, setAmountOut] = useState('');
  const [loading, setLoading] = useState(false);

  async function executeSwap() {
    try {
      setLoading(true);
      
      const provider = new ethers.BrowserProvider(window.ethereum);
      const signer = await provider.getSigner();
      
      const swapRouter = new ethers.Contract(
        SWAP_ROUTER_ADDRESS,
        SwapRouterABI.abi,
        signer
      );
      
      const params = {
        tokenIn: TOKEN_A_ADDRESS,
        tokenOut: TOKEN_B_ADDRESS,
        fee: 3000,
        recipient: await signer.getAddress(),
        deadline: Math.floor(Date.now() / 1000) + 60 * 20,
        amountIn: ethers.parseEther(amountIn),
        amountOutMinimum: ethers.parseEther(amountOut) * 95n / 100n, // 5% slippage
        sqrtPriceLimitX96: 0
      };
      
      const tx = await swapRouter.exactInputSingle(params);
      await tx.wait();
      
      alert('Swap successful!');
    } catch (error) {
      console.error('Swap failed:', error);
      alert('Swap failed: ' + error.message);
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="swap-component">
      <h2>Swap Tokens</h2>
      
      <input
        type="number"
        placeholder="Amount In"
        value={amountIn}
        onChange={(e) => setAmountIn(e.target.value)}
      />
      
      <input
        type="number"
        placeholder="Amount Out (estimated)"
        value={amountOut}
        readOnly
      />
      
      <button onClick={executeSwap} disabled={loading}>
        {loading ? 'Swapping...' : 'Swap'}
      </button>
    </div>
  );
}
```

## Error Handling

```javascript
try {
  const tx = await swapRouter.exactInputSingle(params);
  await tx.wait();
} catch (error) {
  if (error.code === 'ACTION_REJECTED') {
    console.log('User rejected transaction');
  } else if (error.message.includes('Too little received')) {
    console.log('Slippage too high, try increasing slippage tolerance');
  } else if (error.message.includes('STF')) {
    console.log('Insufficient balance');
  } else {
    console.error('Swap failed:', error);
  }
}
```

## Price Impact Calculation

```javascript
async function calculatePriceImpact(poolAddress, amountIn, zeroForOne) {
  const pool = new ethers.Contract(poolAddress, PoolABI.abi, provider);
  
  const [sqrtPriceBefore] = await pool.slot0();
  const priceBefore = (Number(sqrtPriceBefore) / 2**96) ** 2;
  
  // This is simplified - you'd need to simulate the swap for accurate calculation
  const estimatedAmountOut = await getQuote(poolAddress, amountIn, zeroForOne);
  const effectivePrice = amountIn / estimatedAmountOut;
  
  const priceImpact = Math.abs((effectivePrice - priceBefore) / priceBefore * 100);
  
  return priceImpact;
}
```

## Monitoring Events

```javascript
// Listen for swaps
pool.on("Swap", (sender, recipient, amount0, amount1, sqrtPriceX96, liquidity, tick) => {
  console.log("New swap detected!");
  updateUI();
});

// Listen for new positions
positionManager.on("Transfer", async (from, to, tokenId) => {
  if (from === ethers.ZeroAddress) {
    console.log("New position created:", tokenId);
  }
});
```

## Best Practices

1. **Always check token approvals** before transactions
2. **Set appropriate deadlines** (usually 10-20 minutes)
3. **Calculate and enforce slippage** based on pool volatility
4. **Handle all error cases** gracefully
5. **Show transaction progress** to users
6. **Validate inputs** before sending transactions
7. **Use read-only calls** for quotes and estimates
8. **Cache contract instances** to avoid recreation

## Common Pitfalls

❌ **Don't:** Send transactions without approval
✅ **Do:** Always approve tokens first

❌ **Don't:** Use 0 for min amounts in production
✅ **Do:** Calculate proper slippage protection

❌ **Don't:** Ignore gas estimation
✅ **Do:** Estimate gas before transactions

❌ **Don't:** Hard-code addresses
✅ **Do:** Load from deployment config

❌ **Don't:** Forget deadline checks
✅ **Do:** Always set appropriate deadlines

---

For more advanced integration patterns, refer to the main README.md and contract interfaces.
