# HSK Trading Agent

**AI Agent Trading — HSK Chain Horizon Hackathon, Seoul (Track 1)**

An AI trading agent that monitors live markets, analyzes on-chain data, identifies signals and executes orders autonomously — **in a paper (simulated) account**. It has a strict risk system and a conversational interface: you can watch positions and P&L live and adjust position size, trade frequency, risk appetite and target assets by chatting with it.

> **PAPER TRADING ONLY. No real funds, no real orders, no wallet, no private keys.**
> Every number in the dashboard and logs is labelled PAPER, BACKTEST or LIVE price.
> Backtest returns are historical simulations, never presented as live profit.

## Quickstart

```bash
npm install
npm start          # dashboard at http://127.0.0.1:3000/
```

Open the dashboard, type `help` in the chat box. The agent starts polling live prices and evaluating the strategy immediately.

```bash
npm run backtest BTCUSDT 252 60  # backtest BTCUSDT, last 252 days, hourly candles
npm run backtest ETHUSDT 252 60
npm run smoke               # verify feed, strategy, paper engine, chain RPC
```

## How it works

```
live prices (Coinbase public REST, 5s poll, CoinGecko/Kraken fallback)
        │
        ▼
strategy: MA(15/50) crossover + RSI(14) filter + trend filter (price above MA200)
        on CLOSED hourly candles
        │
        ▼
paper engine: simulated fills at live price (+0.1% slippage, +0.1% fee)
        │  risk controls: max position, stop-loss, take-profit,
        │  daily loss limit, max trades/day, cooldown
        ▼
dashboard + chat: positions, P&L, trades, HSK Chain status
        │
HSK Chain testnet monitor (public RPC, read-only)
```

| Module | File | What it does |
|---|---|---|
| Market feed | `src/feed.js` | Live ticker + candles with fallback chain; HashKey symbol validation |
| Strategy | `src/strategy.js` | SMA crossover + RSI filter + trend filter, closed candles only |
| Paper engine | `src/paper.js` | Simulated fills, positions, P&L, all risk controls |
| Chain monitor | `src/chain.js` | HSK testnet block height, tx count, gas (ethers v6) |
| Backtest | `src/backtest.js` | Replays strategy + paper engine on historical candles |
| Agent | `src/agent.js` | Live loop + chat command handler |
| Server/UI | `src/server.js`, `public/index.html` | Dashboard + conversational interface |

## Strategy (explainable, no black box)

- **Entry (LONG, paper):** fast SMA crosses above slow SMA **and** RSI < 65 **and** price is above the 200-hour trend MA — the agent never buys against the trend.
- **Exit (FLAT):** fast SMA crosses back below slow SMA, **or** RSI ≥ 78 (overbought), **or** stop-loss / take-profit triggers.
- **Standard parameters:** MA(15/50) + trend MA(200) on hourly closed candles, RSI(14). Long/flat only — no shorting.
- **Demo mode** (`demoMode: true` in `config.json`): 1-minute candles, MA(5/12), trend filter off, so signals appear within minutes during a demo. The standard parameters are the real strategy; demo mode is labelled as such in the UI and is only for demonstration.
- Signals come from **closed candles only**. The live tick price is used for stop-loss / take-profit checks, never for signals. The trend filter needs 200 candles of warmup; the agent loads 250 and refuses to trade until the trend MA is known (it never trades blind).

## Risk controls

| Control | Default | Config |
|---|---|---|
| Max position size | 20% of equity | `risk.maxPositionPct` |
| Stop-loss per trade | 2.0% | `risk.stopLossPct` |
| Take-profit per trade | 4.0% | `risk.takeProfitPct` |
| Daily loss limit | 5% of day-start equity (halts new entries) | `risk.dailyLossLimitPct` |
| Max trades / day | 10 | `risk.maxTradesPerDay` |
| Cooldown between entries | 60 s | `risk.cooldownSeconds` |

Risk presets: `low` (10% / 1.0% / 2.0%), `medium` (20% / 1.5% / 3.0%), `high` (35% / 2.5% / 5.0%). Change live with `risk low|medium|high` in chat.

## Conversational interface

In the dashboard chat box (or `POST /api/chat`):

```
status            equity, P&L, positions, chain
positions         open paper positions with SL/TP
trades [n]        recent paper trades
pause | resume    halt/resume new entries
risk low|medium|high
size <pct>        max position size, % of equity
buy <SYM> <USD>   manual paper buy   (e.g. buy BTCUSDT 500)
sell <SYM>        manual paper sell
chain             HSK Chain testnet status
config            current strategy + risk settings
backtest [SYM] [d]
strategy          explain the strategy
help
```

## Data sources — what was verified live (2026-12-01)

| Source | Use | Status (verified live) |
|---|---|---|
| Coinbase Exchange public REST | Live ticker + candles (primary) | ✅ Works, no key. BTC $60,373.88, hourly candles OK |
| CoinGecko public API | Price fallback / cross-check | ✅ Works, no key |
| Kraken public API | Price + candles fallback | ✅ Works, no key |
| HashKey SG REST `api-pro.hashkey.com` | `/api/v1/exchangeInfo` (symbol validation), `/api/v1/time` | ✅ Works, no key |
| HSK Chain testnet RPC `testnet.hsk.xyz` | Block height, tx count, gas (chain 133) | ✅ Works, public, no key |
| HashKey SIM sandbox REST | — | ❌ Cloudflare-blocked from this host |
| HashKey public WebSocket | Live trade stream | ❌ 0 messages in a 12 s live test |
| HashKey REST market endpoints | Ticker/klines | ❌ Not documented in the SG API reference; guessed paths 404 |
| Binance public REST | — | ❌ Geo-blocked from this host |
| `hashkey-testnet.drpc.org` | — | ❌ Paid plan required |
| thirdweb HSK testnet RPC | — | ❌ "Invalid chain" |

Notes: HashKey's SG REST reference documents no public kline/ticker REST endpoint (the full 3,980-line reference was read; `Kline` has zero matches) — market data there is WebSocket-only, and the public stream delivered no data from this host. Per the build brief, the feed therefore uses another public source (Coinbase) and says so. Paper fills execute against live Coinbase prices; the agent does **not** pretend to execute on HashKey/HSKSwap. If the judges run it where HashKey's stream is reachable, the feed module is the single place to swap the source.

## Backtest

`npm run backtest [SYMBOL] [DAYS] [INTERVAL_MIN]` — default `BTCUSDT 10 60`.

Output is labelled **BACKTEST (historical simulation — NOT live profit)**: final equity, total return, trade count, win rate, max drawdown. It replays the standard strategy with the same paper engine (same fees, slippage, stops). Past performance does not predict future results.

### 252-day backtest (2026-12-02, 252 days of hourly Coinbase candles, 2026-03-25 → 2026-12-02)

The strategy as shipped now — MA(15/50)+RSI(14, long below 65)+trend MA200, 2% stop-loss / 4% take-profit, hourly candles, 0.1% fee + 0.1% slippage, $10,000 paper start — run over the past 252 days (6,048 hourly bars). The parameters were changed from the previous MA(20/30) version (RSI long below 70, 1.5% stop / 3% take-profit) after a parameter sweep (`scripts/sweep4.mjs`); the numbers below are this variant's run on the 252-day window, not a re-tune on the window itself. BACKTEST (historical simulation — NOT live profit):

| | Buy-and-hold (context) | Shipped: MA(15/50)+RSI(14)+trend MA200 |
|---|---|---|
| BTC, 252d | −16.24% ($10,000 → $8,376.37) | **+0.53%** ($10,052.57 · 10 trades, 5 wins, 50% win rate, max drawdown 1.07%, realized +$72.64) |
| ETH, 252d | −23.08% ($10,000 → $7,692.35) | **+1.07%** ($10,107.20 · 14 trades, 7 wins, 50% win rate, max drawdown 1.36%, realized +$135.40) |

Read this plainly: over a full year the agent finished slightly positive — +0.53% BTC / +1.07% ETH — while simply holding fell 16% / 23%. It protected capital in the drawdowns (max drawdown 1.07% BTC / 1.36% ETH) and lagged the rallies. It beat simply holding by ~17 points (BTC) and ~24 points (ETH), but that is capital preservation plus a handful of winning trades, not a proven edge: 10–14 trades is a small sample, and both runs are barely above zero. The 60-day tuning record below is the earlier, shorter window; the 252-day run above is the current headline.

### Tuning result (2026-12-01, 60 days of hourly Coinbase candles, 2026-10-02 → 2026-12-01)

The strategy was tuned honestly: 324 variants were swept (MA lengths, RSI thresholds, trend filter, Donchian breakout, RSI mean-reversion, 60m and 15m timeframes) with an in-sample / out-of-sample split — tune on the first 40 days, validate on the last 20 days. Fees (0.1%) + slippage (0.1%) and the 1.5% stop-loss / 3% take-profit stayed in every run. **No variant achieved positive out-of-sample returns on both assets** — the window was a severe bear market, and a long-only strategy cannot honestly manufacture gains in it. The strategy shipped at that time was the best honest result from that sweep: capital preservation, not a profit claim.

| | Buy-and-hold (context) | Shipped: MA(20/30)+RSI(14)+trend MA200 |
|---|---|---|
| BTC, 60d | −30.01% ($86,089 → $60,256) | **+0.40%** |
| ETH, 60d | −38.20% ($2,737 → $1,691) | **+0.42%** |

In-sample (first 40d) / out-of-sample (last 20d), $10,000 paper start:

| | In-sample return | In-sample trades | Out-of-sample return | Out-of-sample trades | Max drawdown |
|---|---|---|---|---|---|
| BTC | +0.40% | 2 (100% win) | 0.00% | 0 | 0.11% |
| ETH | +0.42% | 1 (100% win) | 0.00% | 0 | 0.16% |

What happened: the trend filter kept the agent out of the falling market — it traded only 3 times in 60 days (all small wins) and sat in cash for the rest, including the entire out-of-sample window, while BTC fell another 18.6% and ETH 18.2% there. The original MA(10/30) without the trend filter lost −3.60% (BTC) / −3.58% (ETH) over the same 60 days.

Read this plainly: **the out-of-sample result is 0.00% because the agent did not trade at all** — that is the trend filter working as designed, not a profitable edge. Three trades is far too few to claim skill, and in a rising market the same filter would trade much more often. The honest claim is only this: in the worst 60-day window in the data, the agent preserved capital instead of riding a −30%/−38% drawdown. The tuning scripts (`scripts/sweep.mjs`, `sweep2.mjs`, `sweep3.mjs`, `check-split.mjs`) are in the repo so anyone can reproduce these numbers; the 30d/30d split check gives the same picture (chosen: +0.40%/+0.42% total, 0 out-of-sample trades; baseline: −3.60%/−3.58%).

## Configuration

All settings in `config.json` — assets, strategy parameters, risk limits, paper balance ($10,000 starting), feed sources and poll intervals, HSK RPC URL, server port. No secrets anywhere in the repo: there is nothing to configure with keys, because the agent uses only public, keyless endpoints and a read-only testnet RPC.

## Project structure

```
hsk-trading-agent/
├── config.json            # all settings (no secrets)
├── public/index.html      # dashboard + chat UI (no frameworks, no CDN)
├── src/
│   ├── agent.js           # live loop + chat commands
│   ├── backtest.js        # backtest CLI + library
│   ├── chain.js           # HSK testnet monitor (ethers v6)
│   ├── feed.js            # market data with fallbacks
│   ├── paper.js           # simulated execution + risk controls
│   ├── server.js          # HTTP server (dashboard + API)
│   └── strategy.js        # MA crossover + RSI filter
├── scripts/             # smoke.mjs (live checks), sweep*.mjs + check-split.mjs (tuning, reproducible)
├── README.md
└── DEMO.md                # demo-video script
```

## Hackathon submission checklist

- [x] Original code (MIT), no copied submissions
- [x] Runs with `npm install && npm start`
- [x] Demo video script in `DEMO.md`
- [ ] Demo video recorded (Dec 3 morning)
- [ ] Submitted on DoraHacks with Git link + demo video (Dec 3 before 12:00 SGT)

## Disclaimer

Paper/simulated trading only. Nothing here is investment advice, a solicitation to trade, or a promise of profit. Crypto assets are volatile; the backtest is a historical simulation and proves nothing about future performance. No real funds, wallets or keys are used at any point.
