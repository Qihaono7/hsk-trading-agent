# Demo video script — HSK Trading Agent (Track 1: AI Agent Trading)

Target length: ~3 minutes. Record the screen (terminal + browser). Speak plainly;
say "paper" / "simulated" every time a number appears. Do not claim live profit.

## v3 (2026-12-02, 140.62 s) — as built
File: `demo/hsk-trading-agent-demo-v3.mp4` (1280x720, h264+AAC,
SHA-256 `749e3a8baef1f14ad3ab2c03d192331597f1fa6c53e3cbbbfa74bed517498994`).
v1 intact at `demo/hsk-trading-agent-demo.mp4`, v2 intact at
`demo/hsk-trading-agent-demo-v2.mp4`.

Sections (actual): A 0:00–0:14 intro · B 0:14–0:27 live market + chain ·
C 0:27–0:54 chat + live returns strip · D1 0:54–1:29 backtest terminal ·
D2 1:29–1:57 equity-curve chart · E 1:57–2:11 code walkthrough · F 2:11–2:21 close.

## v2 (2026-12-02, 135.99 s) — as built
File: `demo/hsk-trading-agent-demo-v2.mp4` (1280x720, h264+AAC,
SHA-256 `93d3273b9dbb9848cf224044d81f87595d5b3d970b7cdebd7235d973dcd7a763`).
v1 intact at `demo/hsk-trading-agent-demo.mp4`.

Sections (actual): A 0:00–0:14 intro · B 0:14–0:27 live market + chain ·
C 0:27–0:54 chat + live returns strip · D1 0:54–1:24 backtest terminal ·
D2 1:24–1:52 equity-curve chart · E 1:52–2:06 code walkthrough · F 2:06–2:16 close.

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
- The **LIVE RETURNS — SINCE SESSION START (PAPER)** strip sits above the chat
  and stays visible in the same frame as the buy fill: agent paper return next
  to BTC buy-and-hold and ETH buy-and-hold since session start (live session,
  minutes of trading — numbers are small; the backtest carries the returns story).
- Say: "You control it by chatting — position size, risk appetite, manual
  paper trades. The strategy is a moving-average crossover with an RSI filter
  and a trend filter — it never buys against the trend — explained in the
  code, no black box. The returns strip above the chat shows the live paper
  return next to simply holding Bitcoin or Ethereum since this session
  started — minutes only, so the numbers are small."

## 1:40–2:20 — Backtest (terminal + chart)
- In the terminal: `npm run backtest BTCUSDT 252 60 --export demo/equity-curve-btc252-v3.json`
  (v3: the on-camera run is itself the frozen export run, so the terminal
  JSON and the chart/README numbers come from one identical fetch — a
  separate fetch minutes later drifts the B&H benchmark ~0.02–0.1pp because
  the last hourly candle is still forming).
- Show the output: final equity, return %, win rate, max drawdown.
- Then the equity-curve chart (agent vs BTC buy-and-hold vs ETH buy-and-hold,
  same 252-day window, 2026-03-25 → 2026-12-02, 6,048 hourly bars).
- Say, on camera: "This is a BACKTEST — a historical simulation, not live
  profit. Past performance proves nothing about the future. Over the past 252
  days, Bitcoin fell about sixteen percent; the agent's trend filter kept it
  mostly in cash and finished slightly positive — plus zero point five three
  percent in the backtest. Capital preservation, not a profit promise."
- Over the chart: "The chart tells the story: the agent's green line stays
  near flat all year — BTC plus zero point five three percent — while simply
  holding Bitcoin fell about sixteen percent, and holding Ethereum fell about
  twenty-three percent, over the same 252 days. The same strategy on Ethereum
  finished up about one percent. It protected capital in the falls and
  lagged the rallies — a historical simulation, not live profit."

### 252-day backtest numbers (real run, 2026-12-02, frozen)
$10,000 paper start, MA(15/50)+RSI(14, long<65)+trend MA200, SL 2% / TP 4%, 0.1% fee + 0.1% slippage.
- BTC agent **+0.53%** ($10,052.57 · 10 trades, 5 wins, 50% win rate, max DD 1.07%)
- BTC buy-and-hold **−16.24%** ($8,376.37)
- ETH agent **+1.07%** ($10,107.20 · 14 trades, 7 wins, 50% win rate, max DD 1.36%)
- ETH buy-and-hold **−23.08%** ($7,692.35)
README.md carries the same figures, labelled BACKTEST with the window.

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
- [x] Every number on screen is labelled paper/backtest/live-price (never "profit")
- [x] Dashboard "PAPER TRADING" badge visible in at least one shot
- [x] Backtest output visible and called a historical simulation out loud
- [x] Repo link visible at the end
- [ ] Video + Git link submitted on DoraHacks before Dec 3, 12:00 SGT — **Lyu's step, NOT done by Muse**

## v2 checklist (all verified 2026-12-02)
- [x] Burned-in subtitles: one uniform 28pt DejaVu Sans Bold, max 2 lines per
      frame, text matches the spoken words exactly, in sync (verified by
      full re-transcription of the final v2 audio — all 7 lines in order, no
      repeats — and frame spot-checks at t=2/45/60/90/130)
- [x] Terminal em-dash mojibake fixed: xterm under Xvfb launched with
      `LC_ALL=C.UTF-8` + `xterm -u8`, DejaVu Sans Mono; D/E re-recorded,
      em-dashes clean at t=60/80
- [x] 252-day backtest run as-is (no re-tuning), real numbers in voiceover,
      chart and README; agent +0.08% BTC / −1.99% ETH vs B&H −15.43% / −22.84%;
      honesty: protected capital, lagged rallies, no profit promise
- [x] Equity-curve chart in the backtest segment (agent green flat line,
      B&H BTC −15.43%, B&H ETH −22.84%, end labels to two decimals) with its
      own voiceover line (v07), transcribe-verified
- [x] Live returns comparison panel in the dashboard (agent vs BTC vs ETH
      since session start), visible updating in the same frame as the chat
      buy fill (t=45: Agent −0.01%, equity $9,998.84 after the $500 fill)
- [x] Voiceover: Helio avocado_v2:MAI_03 throughout, one pass; every English
      line transcribe-verified with faster-whisper before assembly
- [x] v1 intact (SHA-256 `bc052ca557548a5bd91ec4313c8701d106639d4e206894f828f20e0791e6f4b9`)
- [x] v2 plays end to end: ffprobe 135.99 s, 1280x720 h264+AAC, full decode OK
- [x] Code + README committed locally (`2e828e0`, NOT pushed)

## v3 checklist (all verified 2026-12-02)
- [x] Strategy changed to MA(15/50)+RSI(14, long<65)+trend MA200, SL 2% / TP 4%
      (config.json only — no logic change); README + DEMO.md + chart footer
      updated; demo mode (1m candles, MA 5/12) untouched; risk presets untouched
      (medium still 1.5%/3.0% — presets were not part of this change)
- [x] 252-day backtest re-run with the new strategy, frozen from the on-camera
      export run (window 2026-03-25T13:00Z → 2026-12-02T12:00Z, 6,048 hourly
      bars): agent +0.53% BTC (10 trades, 5 wins, 50% win rate, max DD 1.07%,
      realized +$72.64) / +1.07% ETH (14 trades, 7 wins, 50%, max DD 1.36%,
      realized +$135.40) vs B&H −16.24% / −23.08%; agent numbers bit-identical
      across 4 independent runs (frozen, D-take, verification)
- [x] D terminal re-recorded (35s take = the frozen export run itself, so the
      JSON on screen matches the export file exactly); em-dashes clean;
      strategy line reads MA(15/50); JSON visible ~2s at the end of the section
      (same exposure as v2 — the chart carries the numbers for 27s right after)
- [x] Equity-curve chart re-rendered from the v3 exports (agent +0.53%,
      B&H BTC −16.24%, B&H ETH −23.08%; title keeps the historical-simulation
      declaration; footer shows the new strategy + SL 2% / TP 4%)
- [x] v04/v07 voiceover re-recorded (Helio avocado_v2:MAI_03, --speed 100,
      loudnorm + trim as v2), each transcribe-verified clean (no repeats);
      full v3 mix re-transcribed — all 7 lines in order, numbers match the
      frozen run (16%, 0.53%, 23%, 1%)
- [x] Subtitles for the changed lines rebuilt (uniform 28pt DejaVu Sans Bold,
      max 2 lines/cue, max 42 chars/line); v3 frame-checked at
      t=2/60/80/86/105/120/136 — badge, terminal, chart, code, repo URL all good
- [x] v1 + v2 intact (SHA-256 bc052ca5…e6f4b9 / 93d3273b…d7a763 verified after assembly)
- [x] Code + README + DEMO.md committed locally (NOT pushed — parent pushes)
- [ ] Video + Git link submitted on DoraHacks before Dec 3, 12:00 SGT — **Lyu's step, NOT done by Muse**

## v3 known issues (reported, not hidden)
- B&H benchmark drifts between runs: the frozen B&H (−16.24% BTC / −23.08% ETH)
  is from the on-camera export run; a fresh re-run minutes later reads
  −16.25% / −23.05% (observed range across 4 runs: BTC −16.11%…−16.25%,
  ETH −23.04%…−23.08%). Cause: the last hourly candle is still forming, so its
  close = the live price at fetch time. The voiceover only says "about sixteen
  / twenty-three percent", which covers the whole observed range; the agent's
  own numbers are bit-identical across every run.
- C section is reused from v2 (per brief) and still shows the agent's `strategy`
  reply saying "RSI is below 70" — the old threshold; the new strategy is
  RSI below 65. The reply is legible in the footage (frame f0130). Re-recording
  C would fix it; not done in v3 — needs a decision.
- Subtitle placement quirks inherited from v2 (unchanged footage): A-section
  subtitles overlap the event-log area; C-section subtitles cover the
  quick-command button row; E-section subtitles sit over the code. All text
  stays legible.
