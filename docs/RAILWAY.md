# Running the StocMoon bot on Railway

One Railway service runs everything that has to happen on a schedule:

- the Chainlink price mirror
- the market operator: a market on **every stock × every duration (5m … 30D) plus NVDA vs TSLA battles, 24/7**,
  settled on Hyperliquid's stock perpetual prices (they trade around the clock, weekends included)
- the keeper, which settles the older Chainlink-based markets
- the database indexer that feeds the leaderboard, history and profiles

It only makes outgoing connections, so it needs no domain and no open port.

The repository already contains what Railway needs: `railway.json` and `services/Dockerfile`.

## 1. Create the service
1. Go to **railway.com** and sign in with **GitHub**.
2. **New Project → Deploy from GitHub repo**, then pick **Kennyvincss/Stocmoon**. If it isn't listed, choose
   **Configure GitHub App** and give Railway access to that repository.
3. Railway finds `railway.json` and builds with `services/Dockerfile`. The first build fails or keeps restarting
   until the variables below are set. That's expected.

## 2. Add the variables
Open the service, go to **Variables → Raw Editor**, paste the block below, fill in the values and click **Update
Variables**. You can copy most of it from `services/.env` on your PC.

```
CHAIN_ID=84532
RPC_URL=https://sepolia.base.org
MAINNET_RPC_URL=https://mainnet.base.org
OPERATOR_PRIVATE_KEY=
DATABASE_URL=
INTRADAY_SOURCE=hyperliquid
INTRADAY_LIQUIDITY=1000000
```

| Variable | Where to get it |
| --- | --- |
| `OPERATOR_PRIVATE_KEY` | The operator wallet `0x25AA…059f` (MetaMask → account → Account details → Show private key). Type it in Railway only, never in chat or the repo |
| `DATABASE_URL` | The same Supabase **transaction pooler** URL you added to Vercel (port 6543) |
| `ETHERSCAN_API_KEY` *(optional)* | Your Etherscan key. A second source for past events when Blockscout is slow |

Railway redeploys automatically after you save the variables.

## 3. Stop the bot on your PC
Only **one** copy of the bot may run, because two copies would send transactions from the same wallet at the same time.
Once Railway is running, close the Git Bash window that runs `pnpm bot`.

## 4. Check that it works
Open the service, then **Deployments → View logs**. Within a minute you should see:

```
{"service":"bot","msg":"running","jobs":["relayer","keeper","intraday","indexer"]}
{"service":"indexer","msg":"catching up", ...}
```

- `catching up` means the indexer is reading the chain's history since deployment. This takes up to about 30 minutes
  the first time, then it follows new blocks.
- `"operator","msg":"sent","summary":{"createUpDownMarket":104,...}` — a market for every stock × duration. From then on
  each cycle settles what closed, withdraws its 1 USDC seed and opens the next one, around the clock.
- `not enough USDC to open every market` means the wallet needs more test USDC (about 110 USDC keeps everything open).
- `https://stocmoon.vercel.app/api/health` shows `indexedBlock` getting close to `block`.

## Updates and costs
- Every push to `main` that touches the bot (`services/`, `packages/core/`, `contracts/config/`,
  `contracts/deployments/`) redeploys it automatically.
- The bot is one small Node process. Railway bills by usage; see railway.com/pricing for the current trial and plans.
- Keep the operator wallet funded with Base Sepolia ETH for gas. Prices are published only when needed — every 4
  minutes per stock, plus at the start and end of every round that has bets — roughly 0.002 test ETH a day
  (`INTRADAY_PUSH_MODE=continuous` publishes every 30s instead, about 5× more). With the parimutuel rounds contract deployed it needs **no USDC**: traders' bets are the pool.
  (Without it, the older AMM markets need about 1 USDC each.) The logs show `insufficient funds` when ETH runs low.
