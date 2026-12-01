# Demo video script — HSK Trading Agent (Track 1: AI Agent Trading)

Target length: ~3 minutes. Record the screen (terminal + browser). Speak plainly;
say "paper" / "simulated" every time a number appears. Do not claim live profit.

## Setup (before recording)
1. `cd ~/workspace/hsk-trading-agent && npm install` (already done — skip if installed)
2. `npm start` — wait for `agent starting` + first price lines in the terminal.
3. Open http://127.0.0.1:3000/ in the browser. Keep terminal and browser side by side.

## 0:00–0:20 — Intro (dashboard)
- Show the dashboard header: "PAPER TRADING — SIMULATED, NO REAL FUNDS".
- Say: "This is an AI trading agent for HSK Chain. It watches live prices, reads
  HSK Chain testnet data, and trades in a paper account — no real money moves."

## 0:20–0:50 — Live market + on-chain data
- Point at the live BTC/ETH prices ticking, and the HSK Chain testnet card
  (block number, tx count, gas).
- Say: "Prices are live from a public exchange feed. The chain panel is real
  HSK testnet data over public RPC — block height, transactions, gas."

## 0:50–1:40 — Talk to the agent (chat)
- Type in the chat box, showing each reply:
  1. `status` — equity, P&L, positions.
  2. `buy BTCUSDT 500` — manual paper buy; then `positions` to show the open
     position with its stop-loss and take-profit.
  3. `risk low` — switch the risk preset live.
  4. `strategy` — the agent explains its own rules in one paragraph.
- Say: "You control it by chatting — position size, risk appetite, manual
  paper trades. The strategy is a moving-average crossover with an RSI filter
  and a trend filter — it never buys against the trend — explained in the
  code, no black box."

## 1:40–2:20 — Backtest (terminal)
- In the terminal: `npm run backtest BTCUSDT 60 60`
- Show the output: final equity, return %, win rate, max drawdown.
- Say, on camera: "This is a BACKTEST — a historical simulation, not live
  profit. Past performance proves nothing about the future. Over this 60-day
  window the market fell about 30 percent; the agent's trend filter kept it
  in cash most of the time and finished slightly positive — capital
  preservation, not a profit promise."

## 2:20–2:50 — Code walkthrough (quick)
- Open `src/strategy.js` (MA cross + RSI + trend filter) and `src/paper.js`
  (risk controls: max position, stop-loss, daily loss limit).
- Say: "The whole strategy fits on one screen. Risk limits are enforced in
  the paper engine before any fill."

## 2:50–3:00 — Close
- Show the repo URL on screen: https://github.com/Qihaono7/hsk-trading-agent
- Say: "Paper trading only, open source under MIT. Built for the HSK Chain
  Horizon Hackathon, AI Agent Trading track."

## Checklist before submitting the video
- [ ] Every number on screen is labelled paper/backtest/live-price (never "profit")
- [ ] Dashboard "PAPER TRADING" badge visible in at least one shot
- [ ] Backtest output visible and called a historical simulation out loud
- [ ] Repo link visible at the end
- [ ] Video + Git link submitted on DoraHacks before Dec 3, 12:00 SGT
