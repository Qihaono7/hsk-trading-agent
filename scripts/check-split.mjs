// Robustness check: re-run the chosen strategy on a DIFFERENT split (30d IS / 30d OOS)
// to confirm the trend-filter choice is not a one-split artefact. No selection
// is done on this split — it is reported whatever it says.
// Usage: node scripts/check-split.mjs [SPLIT_DAYS]

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Strategy } from '../src/strategy.js';
import { PaperEngine } from '../src/paper.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
const cached = JSON.parse(readFileSync('/tmp/hsk-sweep-candles.json', 'utf8'));
const data = cached.data;
const splitDays = Number(process.argv[2] ?? 30);
const splitIdx = splitDays * 24;

function runSegmented(candles, params, riskCfg, startingBalance, splitIdx) {
  const strategy = new Strategy(params);
  const engine = new PaperEngine(
    { startingBalanceUsd: startingBalance, feePct: config.paper.feePct, slippagePct: config.paper.slippagePct },
    riskCfg, config.riskPresets,
  );
  const closes = [];
  let peakIS = startingBalance, ddIS = 0, peakOOS = null, ddOOS = 0, eqAtSplit = null, finalEq = startingBalance;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    closes.push(c);
    for (const [symbol, pos] of [...engine.positions]) {
      if (c.low <= pos.stopLoss) engine.closePosition(symbol, pos.stopLoss, c.time, 'BACKTEST STOP_LOSS');
      else if (c.high >= pos.takeProfit) engine.closePosition(symbol, pos.takeProfit, c.time, 'BACKTEST TAKE_PROFIT');
    }
    const evalCandles = closes.slice();
    evalCandles.symbol = candles.symbol;
    const sig = strategy.evaluate(evalCandles);
    const lastPrices = new Map([[candles.symbol, c.close]]);
    if (sig.signal === 'LONG' && !engine.positions.has(candles.symbol)) {
      engine.openLong(candles.symbol, c.close, engine.equity(lastPrices) * riskCfg.maxPositionPct, c.time, sig.reason, lastPrices);
    } else if (sig.signal === 'FLAT' && engine.positions.has(candles.symbol)) {
      engine.closePosition(candles.symbol, c.close, c.time, sig.reason);
    }
    const eq = engine.equity(lastPrices);
    finalEq = eq;
    if (i < splitIdx) {
      if (eq > peakIS) peakIS = eq;
      ddIS = Math.max(ddIS, ((peakIS - eq) / peakIS) * 100);
    } else {
      if (i === splitIdx) { eqAtSplit = eq; peakOOS = eq; }
      if (eq > peakOOS) peakOOS = eq;
      ddOOS = Math.max(ddOOS, ((peakOOS - eq) / peakOOS) * 100);
    }
  }
  const splitTime = candles[splitIdx].time;
  const closed = engine.trades.filter((t) => t.kind === 'PAPER_CLOSE');
  const seg = (trades, startEq, endEq, dd) => {
    const wins = trades.filter((t) => (t.pnl ?? 0) > 0).length;
    return { retPct: ((endEq - startEq) / startEq) * 100, trades: trades.length, wins, winRatePct: trades.length ? (wins / trades.length) * 100 : 0, maxDD: dd };
  };
  return {
    is: seg(closed.filter((t) => t.time < splitTime), startingBalance, eqAtSplit, ddIS),
    oos: seg(closed.filter((t) => t.time >= splitTime), eqAtSplit, finalEq, ddOOS),
    totalRetPct: ((finalEq - startingBalance) / startingBalance) * 100,
  };
}

const sets = [
  ['CHOSEN  MA(20/30)+RSI14+trend200', { fastMaPeriod: 20, slowMaPeriod: 30, rsiPeriod: 14, rsiLongMax: 70, rsiExitMin: 78, trendMaPeriod: 200 }],
  ['BASELINE MA(10/30)+RSI14 no trend', { fastMaPeriod: 10, slowMaPeriod: 30, rsiPeriod: 14, rsiLongMax: 70, rsiExitMin: 78, trendMaPeriod: 0 }],
];
console.log(`split ${splitDays}d IS / ${60 - splitDays}d OOS, 60d hourly, ${data.BTCUSDT[0].time ? new Date(data.BTCUSDT[0].time).toISOString().slice(0, 10) : ''} .. ${new Date(data.BTCUSDT[data.BTCUSDT.length - 1].time).toISOString().slice(0, 10)}`);
for (const [name, p] of sets) {
  console.log(`\n${name}`);
  for (const s of ['BTCUSDT', 'ETHUSDT']) {
    const r = runSegmented(data[s], p, config.risk, config.paper.startingBalanceUsd, splitIdx);
    console.log(`  ${s}: IS ${r.is.retPct.toFixed(2)}% (${r.is.trades} tr, ${r.is.winRatePct.toFixed(0)}% win, DD ${r.is.maxDD.toFixed(2)}%) | OOS ${r.oos.retPct.toFixed(2)}% (${r.oos.trades} tr, ${r.oos.winRatePct.toFixed(0)}% win, DD ${r.oos.maxDD.toFixed(2)}%) | total ${r.totalRetPct.toFixed(2)}%`);
  }
}
