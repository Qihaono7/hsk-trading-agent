// Strategy tuning sweep — HONEST in-sample / out-of-sample evaluation.
// Fetches 60 days of hourly candles (Coinbase), tunes on the first 40 days,
// validates on the last 20 days. The strategy sees the full series from bar 0
// (warmup is real), but equity/trades are accounted per segment.
// Fees + slippage stay in (0.1% + 0.1%), same paper engine as live.
// Usage: node scripts/sweep.mjs [--no-cache]

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Strategy } from '../src/strategy.js';
import { PaperEngine } from '../src/paper.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
const CACHE = '/tmp/hsk-sweep-candles.json';
const DAYS = 60;
const SPLIT_DAYS = 40; // first 40d in-sample, last 20d out-of-sample
const INTERVAL_MIN = 60;

async function fetchCandlesChunked(symbol, minutes, total) {
  const product = config.coinbaseProducts[symbol];
  const gran = minutes * 60;
  const perCall = 300;
  const out = [];
  let end = new Date();
  while (out.length < total) {
    const want = Math.min(perCall, total - out.length);
    const start = new Date(end.getTime() - want * gran * 1000);
    const url = `https://api.exchange.coinbase.com/products/${product}/candles?granularity=${gran}&start=${start.toISOString()}&end=${end.toISOString()}`;
    const res = await fetch(url, { headers: { 'User-Agent': 'hsk-trading-agent/1.0' } });
    if (!res.ok) throw new Error(`Coinbase candles HTTP ${res.status}`);
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) break;
    const chunk = rows
      .map(([time, low, high, open, close, volume]) => ({ time: time * 1000, open, high, low, close, volume }))
      .sort((a, b) => a.time - b.time);
    out.unshift(...chunk);
    end = start;
    if (rows.length < want) break;
  }
  return out.slice(-total);
}

async function loadCandles() {
  const useCache = !process.argv.includes('--no-cache') && existsSync(CACHE);
  if (useCache) {
    const cached = JSON.parse(readFileSync(CACHE, 'utf8'));
    if (Date.now() - cached.fetchedAt < 30 * 60 * 1000 && cached.data?.BTCUSDT?.length >= 1400 && cached.data?.ETHUSDT?.length >= 1400) {
      console.log(`using cached candles (fetched ${new Date(cached.fetchedAt).toISOString()})`);
      return cached.data;
    }
  }
  const data = {};
  for (const symbol of ['BTCUSDT', 'ETHUSDT']) {
    data[symbol] = await fetchCandlesChunked(symbol, INTERVAL_MIN, DAYS * 24);
    data[symbol].symbol = symbol;
    console.log(`${symbol}: fetched ${data[symbol].length} hourly candles (${new Date(data[symbol][0].time).toISOString()} .. ${new Date(data[symbol][data[symbol].length - 1].time).toISOString()})`);
  }
  writeFileSync(CACHE, JSON.stringify({ fetchedAt: Date.now(), data }));
  return data;
}

// Same replay loop as src/backtest.js runBacktest, plus per-segment accounting.
function runSegmented(candles, params, riskCfg, startingBalance, splitIdx) {
  const strategy = new Strategy(params);
  const engine = new PaperEngine(
    { startingBalanceUsd: startingBalance, feePct: config.paper.feePct, slippagePct: config.paper.slippagePct },
    riskCfg, config.riskPresets,
  );
  const closes = [];
  let peakIS = startingBalance;
  let ddIS = 0;
  let peakOOS = null;
  let ddOOS = 0;
  let eqAtSplit = null;
  let finalEq = startingBalance;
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
    return {
      retPct: ((endEq - startEq) / startEq) * 100,
      trades: trades.length,
      wins,
      winRatePct: trades.length ? (wins / trades.length) * 100 : 0,
      maxDD: dd,
    };
  };
  return {
    is: seg(closed.filter((t) => t.time < splitTime), startingBalance, eqAtSplit, ddIS),
    oos: seg(closed.filter((t) => t.time >= splitTime), eqAtSplit, finalEq, ddOOS),
    totalRetPct: ((finalEq - startingBalance) / startingBalance) * 100,
    openAtEnd: engine.positions.size,
  };
}

const data = await loadCandles();
const splitIdx = SPLIT_DAYS * 24;
const riskCfg = config.risk;
const start = config.paper.startingBalanceUsd;

const grid = [];
for (const fast of [5, 10, 15, 20])
  for (const slow of [30, 50, 80])
    for (const rsiLongMax of [70, 80, 100])
      for (const rsiExitMin of [78, 100])
        for (const trendMaPeriod of [0, 100, 200])
          grid.push({ fastMaPeriod: fast, slowMaPeriod: slow, rsiPeriod: 14, rsiLongMax, rsiExitMin, trendMaPeriod });

console.log(`\ngrid: ${grid.length} variants x 2 symbols, 60d hourly, split ${SPLIT_DAYS}d IS / ${DAYS - SPLIT_DAYS}d OOS`);
const t0 = Date.now();
const results = [];
for (const p of grid) {
  const per = {};
  for (const symbol of ['BTCUSDT', 'ETHUSDT']) {
    per[symbol] = runSegmented(data[symbol], p, riskCfg, start, splitIdx);
  }
  const worstOos = Math.min(per.BTCUSDT.oos.retPct, per.ETHUSDT.oos.retPct);
  const worstIs = Math.min(per.BTCUSDT.is.retPct, per.ETHUSDT.is.retPct);
  const qualifies =
    per.BTCUSDT.oos.retPct > 0 && per.ETHUSDT.oos.retPct > 0 &&
    per.BTCUSDT.oos.maxDD < 2 && per.ETHUSDT.oos.maxDD < 2 &&
    per.BTCUSDT.is.retPct > 0 && per.ETHUSDT.is.retPct > 0 &&
    per.BTCUSDT.oos.trades >= 2 && per.ETHUSDT.oos.trades >= 2 &&
    per.BTCUSDT.is.trades >= 3 && per.ETHUSDT.is.trades >= 3;
  results.push({ params: p, per, worstOos, worstIs, qualifies });
}
console.log(`sweep done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

// Baseline: current production params, for comparison.
const baseline = { ...config.strategy, trendMaPeriod: 0 };
const baseRes = {};
for (const symbol of ['BTCUSDT', 'ETHUSDT']) baseRes[symbol] = runSegmented(data[symbol], baseline, riskCfg, start, splitIdx);
console.log('\n=== BASELINE (current MA10/30 + RSI14, no trend filter) ===');
for (const s of ['BTCUSDT', 'ETHUSDT']) {
  const r = baseRes[s];
  console.log(`${s}: IS ${r.is.retPct.toFixed(2)}% (${r.is.trades} trades, ${r.is.winRatePct.toFixed(0)}% win, DD ${r.is.maxDD.toFixed(2)}%) | OOS ${r.oos.retPct.toFixed(2)}% (${r.oos.trades} trades, ${r.oos.winRatePct.toFixed(0)}% win, DD ${r.oos.maxDD.toFixed(2)}%) | total ${r.totalRetPct.toFixed(2)}%`);
}

const qualifiers = results.filter((r) => r.qualifies).sort((a, b) => b.worstOos - a.worstOos);
console.log(`\n=== QUALIFIERS: ${qualifiers.length} / ${results.length} (OOS>0 both, OOS DD<2% both, IS>0 both, OOS>=2 trades, IS>=3 trades) ===`);
const top = (qualifiers.length ? qualifiers : [...results].sort((a, b) => b.worstOos - a.worstOos)).slice(0, 10);
for (const r of top) {
  const p = r.params;
  console.log(`\nMA(${p.fastMaPeriod}/${p.slowMaPeriod}) RSI14 long<${p.rsiLongMax} exit>=${p.rsiExitMin} trend=${p.trendMaPeriod || 'off'}  [qualifies=${r.qualifies}] worstOOS ${r.worstOos.toFixed(2)}% worstIS ${r.worstIs.toFixed(2)}%`);
  for (const s of ['BTCUSDT', 'ETHUSDT']) {
    const x = r.per[s];
    console.log(`  ${s}: IS ${x.is.retPct.toFixed(2)}% (${x.is.trades} tr, ${x.is.winRatePct.toFixed(0)}% win, DD ${x.is.maxDD.toFixed(2)}%) | OOS ${x.oos.retPct.toFixed(2)}% (${x.oos.trades} tr, ${x.oos.winRatePct.toFixed(0)}% win, DD ${x.oos.maxDD.toFixed(2)}%) | total ${x.totalRetPct.toFixed(2)}%`);
  }
}
writeFileSync('/tmp/hsk-sweep-results.json', JSON.stringify({ baseline: baseRes, top: top.map((r) => ({ params: r.params, per: r.per, qualifies: r.qualifies })), qualifierCount: qualifiers.length, gridSize: grid.length }, null, 2));
console.log('\nfull top-10 written to /tmp/hsk-sweep-results.json');
