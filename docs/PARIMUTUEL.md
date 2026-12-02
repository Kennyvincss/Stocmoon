# Parimutuel UP/DOWN rounds (no creator liquidity)

Status: **built** — `contracts/src/StocMoonRounds.sol` (17 Foundry tests incl. fuzz), bot settlement, indexer, web UI.
Tested end to end on a Base Sepolia fork (bets, lock/close proofs, settlement by the bot, claims, refunds, leaderboard).
Goes live once `script/DeployRounds.s.sol` is run by the admin and the address is added to `packages/core/src/rounds.ts`.
Defaults: fee 3% of the losing pool, betting closes 10s before lock, minimum bet 1 USDC, no maximum, all 13 stocks ×
5m/15m/30m/1H/4H/24H/7D/30D, 24/7 on the Hyperliquid-based feeds.

**Betting window** — each (stock, duration) runs in cycles: a 180-second betting window (closing 10s before the start),
then the round itself, during which nobody can bet; the next window opens when it ends. Lock times are
`k × (180 + duration) + 180` on the UTC epoch grid (`bettingWindow` is fixed per deployment). The UI counts down
"Next round starting in N seconds…" during the window and "Next round opens for betting in …" while a round runs.

**Target ("big move") rounds** — leverage-style payouts without borrowing: next to every UP/DOWN round there are rounds
asking *"will the price move at least ±0.5% / ±1% / ±2% from the start price by the close?"* (`targetBps`, admin
allowlist, ±50% max). YES (stored in the UP pool) wins if the close is at or beyond `start × (1 + target)` — checked
exactly as `close × 10000 ≥ start × (10000 + target)` (≤ for negative targets) — NO wins otherwise; there is no tie.
Unlikely targets attract little YES money, so YES pays a large multiple (e.g. 10×) while every loss stays capped at
the stake and no liquidity or margin is involved.

## Why

With the AMM, every market needs seed USDC from whoever opens it, and that liquidity provider takes the other side of
every trade. On mainnet that means real capital at risk on more than 100 markets running 24/7, plus about 25,000
transactions a day to open, settle and recycle them.

In a **parimutuel round**, all UP bets and all DOWN bets go into one pot. When the round closes, the winning side
splits the losing side's money (minus a fee) in proportion to its stakes.

- **The creator provides no liquidity and takes no market risk.** Traders only ever play against each other.
- **No market has to be opened.** A round exists as soon as the first bet arrives, so idle stocks and durations cost
  nothing.
- **The bot does far less work.** It publishes prices on a schedule and settles only rounds that have bets.

| | AMM (today) | Parimutuel (planned) |
| --- | --- | --- |
| Creator capital | Seed every market; at risk | **None** |
| Price you get | Known when you trade | Payout known only at lock (it moves as others bet) |
| Early exit | Sell back to the pool | No: hold until the round closes |
| Empty markets | Always tradable (the pool is the counterparty) | A one-sided round refunds everyone |
| Transactions per round | Create + settle + withdraw, even with no trades | **0** without bets; settle once with bets |

## How a round works

Every (stock, duration) has a fixed time grid, for example 5m rounds lock at :00, :05, :10 UTC. There is **always
exactly one round taking bets** per stock and duration, so everything is tradable 24/7.

```
  betting ────────────────► lock ─────────── live ──────────► close ──► settle ──► claim
  (bets go into UP / DOWN pools)  lock price recorded    close price recorded
```

1. **Betting**: from the previous round's lock until `lockTime − cutoff` (cutoff about 10s, so no bet races the price
   at lock). Bets are USDC into the UP pool or the DOWN pool. A user can add to a bet but not cancel it.
2. **Lock**: the reference price at `lockTime` becomes the round's open price. **Nobody knows it while betting**, so
   late bettors gain no information advantage. Today's AMM markets fix the open price at creation, which would let late
   parimutuel bettors bet on a move that has already happened.
3. **Close**: the price at `closeTime = lockTime + duration`.
4. **Settle**: anyone submits round proofs for the lock and close prices. The same `OracleAdapter.priceAt` check used
   today verifies them, so nobody can choose the prices. The bot does this, and a winner's claim can also trigger it.
5. **Claim**: winners withdraw. Claims are pull-based, can be batched across many rounds, and are never paused.

### Payouts

```
fee     = feeBps × losingPool                 (taken from the losers' money only)
payout  = stake + stake × (losingPool − fee) / winningPool
```

- The fee comes only out of the losing pool, so **a winner never gets back less than they bet**. A fee on the whole pot
  could leave winners below their stake when the losing side is tiny.
- **Close = lock (tie)**: everyone is refunded and no fee is charged.
- **One side empty**: everyone is refunded and no fee is charged.
- **Price stale or unprovable** (feed down, missed resolution window): after the window, anyone can mark the round
  INVALID and everyone is refunded.
- Rounding dust goes to the treasury. Invariant: total paid ≤ pot.

### Round identity

A round's id is `keccak256(asset, duration, lockTime)`. No creation transaction is needed: the first bet writes the
round's parameters (fee, staleness limit, settlement delay), which are snapshotted and immutable.

## Contract: `StocMoonRounds` (new, next to the existing contracts)

- `bet(asset, duration, lockTime, isUp, amount)`: checks the grid, the betting window, min/max bet, pause and
  eligibility (same allowlist rules as today).
- `settle(roundId, lockRound, lockNext, closeRound, closeNext)`: verifies both proofs through `OracleAdapter.priceAt`.
- `claim(roundIds[])`: pays winners and refunds tie, one-sided and invalid rounds; double claims are impossible.
- `invalidate(roundId)`: permissionless, after `closeTime + resolutionWindow`.
- Admin (evented, never retroactive): set fee (capped, e.g. ≤ 5%), min/max bet, enabled durations, pause new bets.
- Reused as-is: `OracleAdapter`, the feeds and mirrors, the 24/7 price operator, eligibility rules and the treasury
  role.
- Positions are internal balances, not ERC-1155, because a bet can't be sold.

**Events**: `BetPlaced`, `RoundSettled` (lock/close price, outcome, pools, fee), `RoundInvalidated`, `Claimed`. They
feed the indexer.

**Tests** (Foundry):
- unit tests for every path: win, lose, tie, one-sided, invalid, late bet, wrong grid, paused, ineligible
- fuzz tests: payouts ≤ pot, and a winner gets ≥ their stake
- invariant: contract USDC ≥ unclaimed liabilities
- proof edge cases reused from the existing oracle tests
- reentrancy and double claims

## Bot

- **Prices**: publish each stock's 24/7 price at every grid boundary (every 5 minutes), plus about 15s before each
  lock and close so the proofs are tight. That's 13 stocks × ~600 a day instead of a push every 30s.
- **Settlement**: only rounds that received bets (from `BetPlaced` events), batched.
- **Removed**: market creation, seed liquidity and liquidity recycling.
- **Estimated load**: a few thousand transactions a day at low usage, against about 25,000 today; it grows with real
  usage, not with the number of stocks × durations.

## Website

- **Stock page**: each duration shows the **Next round** (taking bets: UP pool, DOWN pool, live payout multipliers such
  as "UP pays 1.8×", countdown to lock), the **Live round** (locked: lock price against the live price) and recent
  results.
- **Bet panel**: amount, side, "estimated payout if the round locked now" (clearly marked as changing until lock), and
  the cutoff countdown.
- **Portfolio**: open bets, rounds to claim (one "claim all" transaction), history; P&L comes from bets and claims.
- **Leaderboard and profiles**: the same rules, computed from bets and claims.
- **Database**: migration `0002_rounds.sql` (rounds, bets, claims); the indexer handles the new events.

## Mainnet prerequisites

Parimutuel removes the liquidity problem, not the others:

1. **Independent oracle.** Settlement can't rely on prices the operator publishes. Use a pull oracle where the
   settler submits signed prices for the lock and close timestamps, e.g. Pyth or Chainlink Data Streams. Paid feeds;
   weekend coverage for stocks is limited, so **weekend rounds need a decision**: close them, or accept an
   off-exchange 24/7 source and disclose it.
2. **Security audit** of `StocMoonRounds`.
3. **Legal review.** Real-money prediction markets on stock prices are regulated in most countries.
4. Gas for settlement, hosting and a paid RPC provider.

## Delivery phases

1. Decisions: fee (suggest 3% of the losing pool), bet cutoff, min/max bet, grid origin, weekend policy for mainnet.
2. Contract + tests, then deploy to Base Sepolia next to the AMM. Existing AMM markets run until they expire; nothing
   is migrated.
3. Bot: grid price publishing + settlement; stop opening AMM markets.
4. Indexer, database migration and API routes.
5. UI: next and live rounds, bet panel, claims.
6. Testnet trial with real users, then the mainnet prerequisites above.
