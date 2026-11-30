# Running the StocMoon bot on Railway

One Railway service runs everything that has to happen on a schedule:

- the Chainlink price mirror
- the 24H/7D keeper, including NVDA vs TSLA battles
- the 5m–1H intraday operator (Alpaca prices, extended hours)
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
ALPACA_API_KEY_ID=
ALPACA_API_SECRET=
DATABASE_URL=
KEEPER_ASSETS=0xb20000000000000000000078ee7ce2fE4908108C,0xb2000000000000000000001e800a7f5189430cD0
KEEPER_DURATIONS=86400,604800
KEEPER_LIQUIDITY=10000000
KEEPER_BATTLES=0xb20000000000000000000078ee7ce2fE4908108C:0xb2000000000000000000001e800a7f5189430cD0:86400,0xb20000000000000000000078ee7ce2fE4908108C:0xb2000000000000000000001e800a7f5189430cD0:604800
INTRADAY_HOURS=extended
INTRADAY_DURATIONS=300,900,3600
INTRADAY_LIQUIDITY=5000000
```

| Variable | Where to get it |
| --- | --- |
| `OPERATOR_PRIVATE_KEY` | The operator wallet `0x25AA…059f` (MetaMask → account → Account details → Show private key). Type it in Railway only, never in chat or the repo |
| `ALPACA_API_KEY_ID` / `ALPACA_API_SECRET` | The same Alpaca paper-account keys you added to Vercel |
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
- During US extended hours (04:00–20:00 ET, Mon–Fri) the intraday operator publishes prices and opens 5m/15m/1H
  markets. Outside those hours it waits, which is normal.
- `https://stocmoon.vercel.app/api/health` shows `indexedBlock` getting close to `block`.

## Updates and costs
- Every push to `main` that touches the bot (`services/`, `packages/core/`, `contracts/config/`,
  `contracts/deployments/`) redeploys it automatically.
- The bot is one small Node process. Railway bills by usage; see railway.com/pricing for the current trial and plans.
- Keep the operator wallet funded with Base Sepolia ETH (gas) and test USDC (market liquidity). The logs show
  `insufficient funds` when it runs low.
