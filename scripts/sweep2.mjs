// Sweep round 2 — alternative strategies (MA family failed honestly in round 1).
// Modes: 'meanrev' (RSI oversold bounce) and 'donchian' (breakout).
// Same data, same split, same paper engine, same fees/slippage, same stops.
// Usage: node scripts/sweep2.mjs

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { PaperEngine } from '../src/paper.js';
import { rsi } from '../src/strategy.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
const CACHE = '/tmp/hsk-sweep-candles.json';
const SPLIT_IDX = 40 * 24;

const cached = JSON.parse(readFileSync(CACHE, 'utf8'));
const data = cached.data;

// --- Alternative strategy evaluators (same evaluate() interface) ---

class MeanRevStrategy {
  constructor(p) { this.p = p; this.prevRsi = null; }
  evaluate(candles) {
    const { rsiPeriod, rsiEntry, rsiExit, confirmBullish } = this.p;
    const closes = candles.map((c) => c.close);
    const r = rsi(closes, rsiPeriod);
    const price = closes[closes.length - 1];
    if (r === null || this.prevRsi === null) {
      this.prevRsi = r;
      return { signal: 'HOLD', reason: 'warming up', rsi: r, price };
    }
    const prev = this.prevRsi;
    this.prevRsi = r;
    const last = candles[candles.length - 1];
    const bullish = !confirmBullish || last.close >= last.open;
    if (prev >= rsiEntry && r < rsiEntry && bullish) {
      return { signal: 'LONG', reason: `RSI crossed below ${rsiEntry} (${r.toFixed(1)}) — oversold bounce`, rsi: r, price };
    }
    if (prev < rsiExit && r >= rsiExit) {
      return { signal: 'FLAT', reason: `RSI crossed above ${rsiExit} (${r.toFixed(1)}) — bounce done`, rsi: r, price };
    }
    return { signal: 'HOLD', reason: `RSI ${r.toFixed(1)}`, rsi: r, price };
  }
}

class DonchianStrategy {
  constructor(p) { this.p = p; }
  evaluate(candles) {
    const { entryN, exitM } = this.p;
    if (candles.length < entryN + 1) return { signal: 'HOLD', reason: 'warming up', price: candles[candles.length - 1].close };
    const price = candles[candles.length - 1].close;
    const prev = candles.slice(0, -1);
    const hi = Math.max(...prev.slice(-entryN).map((c) => c.high));
    const lo = Math.min(...prev.slice(-exitM).map((c) => c.low));
    if (price > hi) return { signal: 'LONG', reason: `breakout above ${entryN}h high $${hi.toFixed(2)}`, price };
    if (price < lo) return { signal: 'FLAT', reason: `breakdown below ${exitM}h low $${lo.toFixed(2)}`, price };
    return { signal: 'HOLD', reason: `inside channel ($${lo.toFixed(2)}–$${hi.toFixed(2)})`, price };
  }
}

// Same replay loop as backtest.js, with per-segment accounting.
function runSegmented(candles, makeStrategy, riskCfg, startingBalance, splitIdx) {
  const strategy = makeStrategy();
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
    openAtEnd: engine.positions.size,
  };
}

// Market context: buy-and-hold over the same window.
console.log('=== BUY-AND-HOLD (context — what the market did) ===');
for (const s of ['BTCUSDT', 'ETHUSDT']) {
  const cs = data[s];
  const isRet = ((cs[SPLIT_IDX - 1].close - cs[0].close) / cs[0].close) * 100;
  const oosRet = ((cs[cs.length - 1].close - cs[SPLIT_IDX].close) / cs[SPLIT_IDX].close) * 100;
  console.log(`${s}: IS ${isRet.toFixed(2)}% | OOS ${oosRet.toFixed(2)}% | 60d ${( ((cs[cs.length - 1].close - cs[0].close) / cs[0].close) * 100 ).toFixed(2)}% (first $${cs[0].close.toFixed(0)} -> last $${cs[cs.length - 1].close.toFixed(0)})`);
}

const riskCfg = config.risk;
const start = config.paper.startingBalanceUsd;
const variants = [];
for (const rsiEntry of [25, 30, 35])
  for (const rsiExit of [50, 55, 60, 65])
    for (const confirmBullish of [false, true])
      variants.push({ mode: 'meanrev', rsiPeriod: 14, rsiEntry, rsiExit, confirmBullish });
for (const entryN of [20, 40, 55])
  for (const exitM of [10, 20])
    variants.push({ mode: 'donchian', entryN, exitM });

console.log(`\nround 2: ${variants.length} variants x 2 symbols`);
const results = [];
for (const v of variants) {
  const make = () => (v.mode === 'meanrev' ? new MeanRevStrategy(v) : new DonchianStrategy(v));
  const per = {};
  for (const symbol of ['BTCUSDT', 'ETHUSDT']) per[symbol] = runSegmented(data[symbol], make, riskCfg, start, SPLIT_IDX);
  const worstOos = Math.min(per.BTCUSDT.oos.retPct, per.ETHUSDT.oos.retPct);
  const worstIs = Math.min(per.BTCUSDT.is.retPct, per.ETHUSDT.is.retPct);
  const qualifies =
    per.BTCUSDT.oos.retPct > 0 && per.ETHUSDT.oos.retPct > 0 &&
    per.BTCUSDT.oos.maxDD < 2 && per.ETHUSDT.oos.maxDD < 2 &&
    per.BTCUSDT.is.retPct > 0 && per.ETHUSDT.is.retPct > 0 &&
    per.BTCUSDT.oos.trades >= 2 && per.ETHUSDT.oos.trades >= 2 &&
    per.BTCUSDT.is.trades >= 3 && per.ETHUSDT.is.trades >= 3;
  results.push({ params: v, per, worstOos, worstIs, qualifies });
}
const qualifiers = results.filter((r) => r.qualifies).sort((a, b) => b.worstOos - a.worstOos);
console.log(`\n=== QUALIFIERS: ${qualifiers.length} / ${results.length} ===`);
const top = (qualifiers.length ? qualifiers : [...results].sort((a, b) => b.worstOos - a.worstOos)).slice(0, 12);
for (const r of top) {
  const p = r.params;
  const desc = p.mode === 'meanrev'
    ? `meanrev RSI(${p.rsiPeriod}) entry<${p.rsiEntry} exit>=${p.rsiExit} confirmBullish=${p.confirmBullish}`
    : `donchian entryN=${p.entryN} exitM=${p.exitM}`;
  console.log(`\n${desc}  [qualifies=${r.qualifies}] worstOOS ${r.worstOos.toFixed(2)}% worstIS ${r.worstIs.toFixed(2)}%`);
  for (const s of ['BTCUSDT', 'ETHUSDT']) {
    const x = r.per[s];
    console.log(`  ${s}: IS ${x.is.retPct.toFixed(2)}% (${x.is.trades} tr, ${x.is.winRatePct.toFixed(0)}% win, DD ${x.is.maxDD.toFixed(2)}%) | OOS ${x.oos.retPct.toFixed(2)}% (${x.oos.trades} tr, ${x.oos.winRatePct.toFixed(0)}% win, DD ${x.oos.maxDD.toFixed(2)}%) | total ${x.totalRetPct.toFixed(2)}%`);
  }
}
writeFileSync('/tmp/hsk-sweep2-results.json', JSON.stringify({ top: top.map((r) => ({ params: r.params, per: r.per, qualifies: r.qualifies })), qualifierCount: qualifiers.length }, null, 2));
console.log('\nresults written to /tmp/hsk-sweep2-results.json');
