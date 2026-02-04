# Backend API Reference

## Contract Addresses

Load from `deployments/latest.json`:

```javascript
const deployment = require('./deployments/latest.json');

const addresses = {
  factory: deployment.contracts.Factory,
  swapRouter: deployment.contracts.SwapRouter,
  positionManager: deployment.contracts.NonfungiblePositionManager,
  weth9: deployment.contracts.WETH9
};
```

## Core Contract Methods

### UniswapV3Factory

#### `createPool(address tokenA, address tokenB, uint24 fee)`
Creates a new liquidity pool.

**Parameters:**
- `tokenA`: First token address
- `tokenB`: Second token address  
- `fee`: Fee tier (500, 3000, or 10000)

**Returns:** Pool address

**Events:** `PoolCreated(address token0, address token1, uint24 fee, int24 tickSpacing, address pool)`

#### `getPool(address tokenA, address tokenB, uint24 fee)`
Get pool address for token pair.

**Returns:** Pool address or zero address if doesn't exist

---

### UniswapV3Pool

#### `initialize(uint160 sqrtPriceX96)`
Initialize pool with starting price.

**Parameters:**
- `sqrtPriceX96`: sqrt(price) * 2^96

#### `mint(address recipient, int24 tickLower, int24 tickUpper, uint128 amount, bytes data)`
Add liquidity to specific price range.

**Returns:** `(uint256 amount0, uint256 amount1)`

#### `burn(int24 tickLower, int24 tickUpper, uint128 amount)`
Remove liquidity from position.

**Returns:** `(uint256 amount0, uint256 amount1)`

#### `collect(address recipient, int24 tickLower, int24 tickUpper, uint128 amount0Requested, uint128 amount1Requested)`
Collect fees and tokens from position.

**Returns:** `(uint128 amount0, uint128 amount1)`

#### `swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160 sqrtPriceLimitX96, bytes data)`
Execute a swap.

**Parameters:**
- `recipient`: Address to receive output tokens
- `zeroForOne`: Direction (true = token0->token1)
- `amountSpecified`: Input amount (positive) or output amount (negative)
- `sqrtPriceLimitX96`: Price limit
- `data`: Callback data

**Returns:** `(int256 amount0, int256 amount1)`

#### View Functions

```solidity
function token0() external view returns (address);
function token1() external view returns (address);
function fee() external view returns (uint24);
function tickSpacing() external view returns (int24);
function liquidity() external view returns (uint128);

function slot0() external view returns (
    uint160 sqrtPriceX96,
    int24 tick,
    uint16 observationIndex,
    uint16 observationCardinality,
    uint16 observationCardinalityNext,
    uint8 feeProtocol,
    bool unlocked
);

function positions(bytes32 key) external view returns (
    uint128 liquidity,
    uint256 feeGrowthInside0LastX128,
    uint256 feeGrowthInside1LastX128,
    uint128 tokensOwed0,
    uint128 tokensOwed1
);
```

---

### SwapRouter

#### `exactInputSingle(ExactInputSingleParams params)`
Swap exact input amount for maximum output.

**Struct:**
```solidity
struct ExactInputSingleParams {
    address tokenIn;
    address tokenOut;
    uint24 fee;
    address recipient;
    uint256 deadline;
    uint256 amountIn;
    uint256 amountOutMinimum;
    uint160 sqrtPriceLimitX96;
}
```

**Returns:** `uint256 amountOut`

#### `exactInput(ExactInputParams params)`
Multi-hop swap with exact input.

**Struct:**
```solidity
struct ExactInputParams {
    bytes path;  // encoded as: token0 + fee + token1 + fee + token2
    address recipient;
    uint256 deadline;
    uint256 amountIn;
    uint256 amountOutMinimum;
}
```

#### `exactOutputSingle(ExactOutputSingleParams params)`
Swap minimum input for exact output.

#### `exactOutput(ExactOutputParams params)`
Multi-hop swap with exact output.

---

### NonfungiblePositionManager

#### `mint(MintParams params)`
Create new liquidity position as NFT.

**Struct:**
```solidity
struct MintParams {
    address token0;
    address token1;
    uint24 fee;
    int24 tickLower;
    int24 tickUpper;
    uint256 amount0Desired;
    uint256 amount1Desired;
    uint256 amount0Min;
    uint256 amount1Min;
    address recipient;
    uint256 deadline;
}
```

**Returns:** `(uint256 tokenId, uint128 liquidity, uint256 amount0, uint256 amount1)`

#### `increaseLiquidity(IncreaseLiquidityParams params)`
Add liquidity to existing position.

**Returns:** `(uint128 liquidity, uint256 amount0, uint256 amount1)`

#### `decreaseLiquidity(DecreaseLiquidityParams params)`
Remove liquidity from position.

**Returns:** `(uint256 amount0, uint256 amount1)`

#### `collect(CollectParams params)`
Collect fees and tokens.

**Returns:** `(uint256 amount0, uint256 amount1)`

#### `burn(uint256 tokenId)`
Burn NFT position (must be empty).

#### `positions(uint256 tokenId)`
Get position details.

**Returns:**
```solidity
(
    uint96 nonce,
    address operator,
    address token0,
    address token1,
    uint24 fee,
    int24 tickLower,
    int24 tickUpper,
    uint128 liquidity,
    uint256 feeGrowthInside0LastX128,
    uint256 feeGrowthInside1LastX128,
    uint128 tokensOwed0,
    uint128 tokensOwed1
)
```

---

## Events Reference

### Factory Events

```solidity
event PoolCreated(
    address indexed token0,
    address indexed token1,
    uint24 indexed fee,
    int24 tickSpacing,
    address pool
);
```

### Pool Events

```solidity
event Initialize(uint160 sqrtPriceX96, int24 tick);

event Mint(
    address sender,
    address indexed owner,
    int24 indexed tickLower,
    int24 indexed tickUpper,
    uint128 amount,
    uint256 amount0,
    uint256 amount1
);

event Burn(
    address indexed owner,
    int24 indexed tickLower,
    int24 indexed tickUpper,
    uint128 amount,
    uint256 amount0,
    uint256 amount1
);

event Swap(
    address indexed sender,
    address indexed recipient,
    int256 amount0,
    int256 amount1,
    uint160 sqrtPriceX96,
    uint128 liquidity,
    int24 tick
);

event Collect(
    address indexed owner,
    address recipient,
    int24 indexed tickLower,
    int24 indexed tickUpper,
    uint128 amount0,
    uint128 amount1
);
```

---

## Backend Integration Examples

### Node.js Event Indexer

```javascript
const { ethers } = require('ethers');
const fs = require('fs');

// Setup provider
const provider = new ethers.JsonRpcProvider(process.env.RPC_URL);

// Load contracts
const deployment = JSON.parse(fs.readFileSync('./deployments/latest.json'));
const factoryABI = JSON.parse(fs.readFileSync('./artifacts/contracts/core/UniswapV3Factory.sol/UniswapV3Factory.json')).abi;
const poolABI = JSON.parse(fs.readFileSync('./artifacts/contracts/core/UniswapV3Pool.sol/UniswapV3Pool.json')).abi;

const factory = new ethers.Contract(deployment.contracts.Factory, factoryABI, provider);

// Index all pools
async function indexPools() {
  const pools = [];
  
  const filter = factory.filters.PoolCreated();
  const events = await factory.queryFilter(filter, 0, 'latest');
  
  for (const event of events) {
    const { token0, token1, fee, pool } = event.args;
    
    pools.push({
      address: pool,
      token0,
      token1,
      fee: fee.toString(),
      blockNumber: event.blockNumber,
      txHash: event.transactionHash
    });
  }
  
  return pools;
}

// Monitor swaps
async function monitorSwaps(poolAddress) {
  const pool = new ethers.Contract(poolAddress, poolABI, provider);
  
  pool.on('Swap', async (sender, recipient, amount0, amount1, sqrtPriceX96, liquidity, tick) => {
    const block = await provider.getBlock('latest');
    
    const swapData = {
      timestamp: block.timestamp,
      sender,
      recipient,
      amount0: amount0.toString(),
      amount1: amount1.toString(),
      sqrtPriceX96: sqrtPriceX96.toString(),
      liquidity: liquidity.toString(),
      tick,
      txHash: (await provider.getTransaction(sender)).hash
    };
    
    // Save to database
    await saveSwapToDatabase(swapData);
    
    console.log('New swap:', swapData);
  });
}

// Get pool state
async function getPoolState(poolAddress) {
  const pool = new ethers.Contract(poolAddress, poolABI, provider);
  
  const [sqrtPriceX96, tick] = await pool.slot0();
  const liquidity = await pool.liquidity();
  const token0 = await pool.token0();
  const token1 = await pool.token1();
  const fee = await pool.fee();
  
  return {
    token0,
    token1,
    fee: fee.toString(),
    sqrtPriceX96: sqrtPriceX96.toString(),
    tick,
    liquidity: liquidity.toString(),
    price: (Number(sqrtPriceX96) / 2**96) ** 2
  };
}
```

### REST API Example (Express)

```javascript
const express = require('express');
const { ethers } = require('ethers');
const app = express();

const provider = new ethers.JsonRpcProvider(process.env.RPC_URL);
const deployment = require('./deployments/latest.json');

// Get pool info
app.get('/api/pool/:address', async (req, res) => {
  try {
    const poolState = await getPoolState(req.params.address);
    res.json(poolState);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get quote for swap
app.get('/api/quote', async (req, res) => {
  try {
    const { tokenIn, tokenOut, amountIn, fee } = req.query;
    
    const poolAddress = await factory.getPool(tokenIn, tokenOut, fee);
    const quote = await getQuote(poolAddress, amountIn, tokenIn < tokenOut);
    
    res.json({
      amountIn,
      amountOut: quote.toString(),
      priceImpact: await calculatePriceImpact(poolAddress, amountIn, tokenIn < tokenOut)
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get all pools
app.get('/api/pools', async (req, res) => {
  try {
    const pools = await indexPools();
    res.json(pools);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Get user positions
app.get('/api/positions/:address', async (req, res) => {
  try {
    const positionManager = new ethers.Contract(
      deployment.contracts.NonfungiblePositionManager,
      positionManagerABI,
      provider
    );
    
    // Get Transfer events to find user's NFTs
    const filter = positionManager.filters.Transfer(null, req.params.address);
    const events = await positionManager.queryFilter(filter);
    
    const positions = [];
    for (const event of events) {
      const tokenId = event.args.tokenId;
      const position = await positionManager.positions(tokenId);
      positions.push({ tokenId: tokenId.toString(), ...position });
    }
    
    res.json(positions);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

app.listen(3000, () => console.log('API running on port 3000'));
```

### WebSocket for Real-Time Updates

```javascript
const WebSocket = require('ws');
const wss = new WebSocket.Server({ port: 8080 });

wss.on('connection', (ws) => {
  // Subscribe to pool events
  ws.on('message', async (message) => {
    const { action, poolAddress } = JSON.parse(message);
    
    if (action === 'subscribe') {
      const pool = new ethers.Contract(poolAddress, poolABI, provider);
      
      pool.on('Swap', (...args) => {
        ws.send(JSON.stringify({
          event: 'Swap',
          data: args
        }));
      });
      
      pool.on('Mint', (...args) => {
        ws.send(JSON.stringify({
          event: 'Mint',
          data: args
        }));
      });
    }
  });
});
```

### GraphQL Schema Example

```graphql
type Pool {
  id: ID!
  token0: Token!
  token1: Token!
  fee: Int!
  sqrtPriceX96: String!
  tick: Int!
  liquidity: String!
  volumeUSD: Float!
  tvlUSD: Float!
}

type Swap {
  id: ID!
  pool: Pool!
  sender: String!
  recipient: String!
  amount0: String!
  amount1: String!
  timestamp: Int!
  txHash: String!
}

type Query {
  pools: [Pool!]!
  pool(id: ID!): Pool
  swaps(poolId: ID!, limit: Int): [Swap!]!
  userPositions(address: String!): [Position!]!
}
```

---

## Database Schema Suggestions

### Pools Table
```sql
CREATE TABLE pools (
  address VARCHAR(42) PRIMARY KEY,
  token0 VARCHAR(42) NOT NULL,
  token1 VARCHAR(42) NOT NULL,
  fee INTEGER NOT NULL,
  tick_spacing INTEGER NOT NULL,
  created_block INTEGER NOT NULL,
  created_tx VARCHAR(66) NOT NULL,
  INDEX idx_tokens (token0, token1, fee)
);
```

### Swaps Table
```sql
CREATE TABLE swaps (
  id SERIAL PRIMARY KEY,
  pool_address VARCHAR(42) NOT NULL,
  sender VARCHAR(42) NOT NULL,
  recipient VARCHAR(42) NOT NULL,
  amount0 DECIMAL(78, 0) NOT NULL,
  amount1 DECIMAL(78, 0) NOT NULL,
  sqrt_price_x96 DECIMAL(78, 0) NOT NULL,
  liquidity DECIMAL(38, 0) NOT NULL,
  tick INTEGER NOT NULL,
  block_number INTEGER NOT NULL,
  tx_hash VARCHAR(66) NOT NULL,
  timestamp INTEGER NOT NULL,
  INDEX idx_pool (pool_address),
  INDEX idx_timestamp (timestamp),
  INDEX idx_sender (sender)
);
```

### Positions Table
```sql
CREATE TABLE positions (
  token_id BIGINT PRIMARY KEY,
  owner VARCHAR(42) NOT NULL,
  pool_address VARCHAR(42) NOT NULL,
  tick_lower INTEGER NOT NULL,
  tick_upper INTEGER NOT NULL,
  liquidity DECIMAL(38, 0) NOT NULL,
  tokens_owed0 DECIMAL(38, 0) NOT NULL,
  tokens_owed1 DECIMAL(38, 0) NOT NULL,
  INDEX idx_owner (owner),
  INDEX idx_pool (pool_address)
);
```

---

## Price Calculation Utilities

```javascript
// Convert sqrtPriceX96 to human-readable price
function sqrtPriceX96ToPrice(sqrtPriceX96, decimals0, decimals1) {
  const price = (Number(sqrtPriceX96) / 2**96) ** 2;
  return price * (10 ** (decimals0 - decimals1));
}

// Convert price to sqrtPriceX96
function priceToSqrtPriceX96(price, decimals0, decimals1) {
  const adjustedPrice = price / (10 ** (decimals0 - decimals1));
  return BigInt(Math.sqrt(adjustedPrice) * 2**96);
}

// Convert tick to price
function tickToPrice(tick, decimals0, decimals1) {
  const price = 1.0001 ** tick;
  return price * (10 ** (decimals0 - decimals1));
}

// Convert price to tick
function priceToTick(price, decimals0, decimals1) {
  const adjustedPrice = price / (10 ** (decimals0 - decimals1));
  return Math.floor(Math.log(adjustedPrice) / Math.log(1.0001));
}
```

---

For more examples and detailed integration patterns, see `INTEGRATION.md`.
