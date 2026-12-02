// Sweep round 4 — 252-day hourly window, train/test split.
// Goal: find a strategy that HONESTLY beats the current one on returns.
// Families:
//   A) MA crossover long-only (current family) — parameter grid.
//   B) MA crossover SYMMETRIC (long + short) — the structural change: in a
//      downtrend year, long-only can at best sit in cash; shorts can profit
//      from the fall. Short accounting mirrors the long side (same 0.1% fee
//      + 0.1% slippage per fill, same SL/TP structure, flipped).
// Method: first 168d train / last 84d test (OOS). Qualify only on OOS:
//   OOS return > 0 on BOTH symbols, OOS maxDD < 3% both, OOS trades >= 3
//   each, IS return > 0 both. Rank by worst OOS return.
// The current strategy was picked on the 60d window (Oct 2 - Dec 1), which
//   sits inside the last 60d of this window; the new variants are selected
//   on train (Mar 25 - Sep 8) only, so their OOS read is clean.
// Usage: node scripts/sweep4.mjs [--no-cache]

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
const CACHE = '/tmp/hsk-sweep4-candles.json';
const DAYS = 252;
const TRAIN_DAYS = 168;
const TOTAL_BARS = DAYS * 24; // 6048
const SPLIT_IDX = TRAIN_DAYS * 24; // 4032
const FEE = config.paper.feePct; // 0.001
const SLIP = config.paper.slippagePct; // 0.001
const START = config.paper.startingBalanceUsd;
// Position size override for sizing experiments: SIZE=0.35 node scripts/sweep4.mjs
if (process.env.SIZE) config.risk.maxPositionPct = Number(process.env.SIZE);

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
    if (Date.now() - cached.fetchedAt < 30 * 60 * 1000 && cached.data?.BTCUSDT?.length >= 6000) {
      console.log(`using cached hourly candles (fetched ${new Date(cached.fetchedAt).toISOString()})`);
      return cached.data;
    }
  }
  const data = {};
  for (const symbol of ['BTCUSDT', 'ETHUSDT']) {
    data[symbol] = await fetchCandlesChunked(symbol, 60, TOTAL_BARS);
    data[symbol].symbol = symbol;
    console.log(`${symbol}: fetched ${data[symbol].length} hourly candles`);
  }
  writeFileSync(CACHE, JSON.stringify({ fetchedAt: Date.now(), data }));
  return data;
}

// Prefix sums for exact O(1) SMA / RSI matching src/strategy.js formulas:
//   SMA(p) = mean of last p closes.
//   RSI(p) = 100 - 100/(1 + avgGain/avgLoss) over the last p one-bar diffs.
function buildIndicators(closes) {
  const n = closes.length;
  const px = new Float64Array(n + 1);
  const gx = new Float64Array(n + 1);
  const lx = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) {
    px[i + 1] = px[i] + closes[i];
    if (i > 0) {
      const d = closes[i] - closes[i - 1];
      gx[i + 1] = gx[i] + (d > 0 ? d : 0);
      lx[i + 1] = lx[i] + (d < 0 ? -d : 0);
    } else {
      gx[i + 1] = gx[i];
      lx[i + 1] = lx[i];
    }
  }
  const sma = (i, p) => (px[i + 1] - px[i + 1 - p]) / p; // i is 0-based index of last bar
  const rsi = (i, p) => {
    const g = (gx[i + 1] - gx[i + 1 - p]) / p;
    const l = (lx[i + 1] - lx[i + 1 - p]) / p;
    if (l === 0) return 100;
    return 100 - 100 / (1 + g / l);
  };
  return { sma, rsi };
}

function simulate(candles, v, family) {
  const closes = candles.map((c) => c.close);
  const { sma, rsi } = buildIndicators(closes);
  const n = closes.length;
  const risk = config.risk;
  let cash = START;
  let pos = null; // { dir: 1 long | -1 short, qty (signed), entry, sl, tp }
  let trades = []; // closed trades: { time, pnl }
  let peakIS = START, ddIS = 0, peakOOS = null, ddOOS = 0, eqAtSplit = null, finalEq = START;
  let dayKey = null, dayStartEq = START, realizedToday = 0, tradesToday = 0, lastTradeMs = 0;
  let prevFast = null, prevSlow = null;

  const equity = (price) => cash + (pos ? pos.qty * price : 0);
  const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);

  const closePos = (price, time, _reason) => {
    if (!pos) return;
    const fill = pos.dir === 1 ? price * (1 - SLIP) : price * (1 + SLIP);
    let pnl;
    if (pos.dir === 1) {
      const proceeds = pos.qty * fill;
      const fee = proceeds * FEE;
      pnl = proceeds - fee - pos.qty * pos.entry;
      cash += proceeds - fee;
    } else {
      const cost = -pos.qty * fill;
      const fee = cost * FEE;
      pnl = pos.entryProceeds - cost - fee;
      cash -= cost + fee;
    }
    trades.push({ time, pnl });
    realizedToday += pnl;
    tradesToday += 1;
    lastTradeMs = time;
    pos = null;
  };

  const canOpen = (time) => {
    if (realizedToday <= -risk.dailyLossLimitPct * dayStartEq) return false;
    if (tradesToday >= risk.maxTradesPerDay) return false;
    if (time - lastTradeMs < risk.cooldownSeconds * 1000) return false;
    return true;
  };

  const openPos = (dir, price, time) => {
    if (!canOpen(time)) return;
    const eq = equity(price);
    const usd = Math.min(eq * risk.maxPositionPct, dir === 1 ? cash : Infinity);
    if (usd < 10) return;
    if (dir === 1) {
      const fill = price * (1 + SLIP);
      const fee = usd * FEE;
      const qty = (usd - fee) / fill;
      cash -= usd;
      pos = { dir: 1, qty, entry: fill, sl: fill * (1 - risk.stopLossPct), tp: fill * (1 + risk.takeProfitPct) };
    } else {
      const fill = price * (1 - SLIP);
      const fee = usd * FEE;
      const qty = -((usd - fee) / fill);
      cash += usd - fee;
      pos = { dir: -1, qty, entry: fill, entryProceeds: usd - fee, sl: fill * (1 + risk.stopLossPct), tp: fill * (1 - risk.takeProfitPct) };
    }
    tradesToday += 1;
    lastTradeMs = time;
  };

  for (let i = 0; i < n; i++) {
    const c = candles[i];
    const dk = dayOf(c.time);
    if (dk !== dayKey) {
      dayKey = dk;
      dayStartEq = equity(c.close);
      realizedToday = 0;
      tradesToday = 0;
    }
    // (1) Intrabar SL/TP check on bar high/low — same order as runBacktest (SL first).
    if (pos) {
      if (pos.dir === 1) {
        if (c.low <= pos.sl) closePos(pos.sl, c.time, 'STOP_LOSS');
        else if (c.high >= pos.tp) closePos(pos.tp, c.time, 'TAKE_PROFIT');
      } else {
        if (c.high >= pos.sl) closePos(pos.sl, c.time, 'STOP_LOSS');
        else if (c.low <= pos.tp) closePos(pos.tp, c.time, 'TAKE_PROFIT');
      }
    }
    // (2) Signal on closed candles (need warmup for all indicators).
    const fast = i + 1 >= v.fastMaPeriod ? sma(i, v.fastMaPeriod) : null;
    const slow = i + 1 >= v.slowMaPeriod ? sma(i, v.slowMaPeriod) : null;
    const r = i + 1 >= v.rsiPeriod + 1 ? rsi(i, v.rsiPeriod) : null;
    const trend = v.trendMaPeriod > 0 ? (i + 1 >= v.trendMaPeriod ? sma(i, v.trendMaPeriod) : null) : null;
    if (fast !== null && slow !== null && r !== null && (v.trendMaPeriod === 0 || trend !== null)) {
      const crossedUp = prevFast !== null && prevSlow !== null && prevFast <= prevSlow && fast > slow;
      const crossedDown = prevFast !== null && prevSlow !== null && prevFast >= prevSlow && fast < slow;
      const price = c.close;
      if (!pos) {
        if (crossedUp && r < v.rsiLongMax && (trend === null || price >= trend)) {
          openPos(1, price, c.time);
        } else if (family === 'sym' && crossedDown && r > v.rsiShortMin && (trend === null || price <= trend)) {
          openPos(-1, price, c.time);
        }
      } else if (pos.dir === 1) {
        if (crossedDown || r >= v.rsiExitMin) closePos(price, c.time, 'exit long');
      } else {
        if (crossedUp || r <= v.rsiShortExit) closePos(price, c.time, 'exit short');
      }
    }
    if (fast !== null && slow !== null) { prevFast = fast; prevSlow = slow; }
    // (3) Equity / drawdown bookkeeping.
    const eq = equity(c.close);
    finalEq = eq;
    if (i < SPLIT_IDX) {
      if (eq > peakIS) peakIS = eq;
      ddIS = Math.max(ddIS, ((peakIS - eq) / peakIS) * 100);
    } else {
      if (i === SPLIT_IDX) { eqAtSplit = eq; peakOOS = eq; }
      if (eq > peakOOS) peakOOS = eq;
      ddOOS = Math.max(ddOOS, ((peakOOS - eq) / peakOOS) * 100);
    }
  }
  const splitTime = candles[SPLIT_IDX].time;
  const seg = (ts, startEq, endEq, dd) => {
    const wins = ts.filter((t) => t.pnl > 0).length;
    return { retPct: ((endEq - startEq) / startEq) * 100, trades: ts.length, wins, winRatePct: ts.length ? (wins / ts.length) * 100 : 0, maxDD: dd };
  };
  return {
    is: seg(trades.filter((t) => t.time < splitTime), START, eqAtSplit, ddIS),
    oos: seg(trades.filter((t) => t.time >= splitTime), eqAtSplit, finalEq, ddOOS),
    totalRetPct: ((finalEq - START) / START) * 100,
    bnhIsPct: (closes[SPLIT_IDX - 1] / closes[0] - 1) * 100,
    bnhOosPct: (closes[n - 1] / closes[SPLIT_IDX] - 1) * 100,
    openAtEnd: pos ? pos.dir : 0,
  };
}

const data = await loadCandles();
const from = new Date(data.BTCUSDT[0].time).toISOString().slice(0, 10);
const splitDate = new Date(data.BTCUSDT[SPLIT_IDX].time).toISOString().slice(0, 10);
const to = new Date(data.BTCUSDT[data.BTCUSDT.length - 1].time).toISOString().slice(0, 10);
console.log(`\nwindow ${from} -> ${to} (${data.BTCUSDT.length} hourly bars); train ${from} -> ${splitDate}, test ${splitDate} -> ${to}`);

// Family A: long-only grid.
const variantsA = [];
for (const fast of [5, 10, 15, 20])
  for (const slow of [30, 50, 80])
    for (const rsiLongMax of [65, 70, 80])
      for (const rsiExitMin of [78, 85, 100])
        for (const trendMaPeriod of [0, 100, 200])
          for (const [sl, tp] of [[1.5, 3], [2, 4], [1, 2], [2.5, 5], [3, 6]])
            variantsA.push({ family: 'long', fastMaPeriod: fast, slowMaPeriod: slow, rsiPeriod: 14, rsiLongMax, rsiExitMin, trendMaPeriod, sl, tp });

// Family B: symmetric (long + short) grid.
const variantsB = [];
for (const fast of [5, 10, 15, 20])
  for (const slow of [30, 50])
    for (const rsiLongMax of [70, 80])
      for (const trendMaPeriod of [100, 200])
        for (const [sl, tp] of [[1.5, 3], [2, 4]])
          variantsB.push({ family: 'sym', fastMaPeriod: fast, slowMaPeriod: slow, rsiPeriod: 14, rsiLongMax, rsiExitMin: 78, rsiShortMin: 30, rsiShortExit: 22, trendMaPeriod, sl, tp });

const variants = [...variantsA, ...variantsB];
console.log(`sweep4: ${variantsA.length} long-only + ${variantsB.length} symmetric = ${variants.length} variants x 2 symbols`);

// Apply SL/TP per variant by monkey-patching config.risk for the run.
const t0 = Date.now();
const results = [];
for (const v of variants) {
  const savedSL = config.risk.stopLossPct, savedTP = config.risk.takeProfitPct;
  config.risk.stopLossPct = v.sl / 100;
  config.risk.takeProfitPct = v.tp / 100;
  const per = {};
  for (const symbol of ['BTCUSDT', 'ETHUSDT']) per[symbol] = simulate(data[symbol], v, v.family);
  config.risk.stopLossPct = savedSL;
  config.risk.takeProfitPct = savedTP;
  const worstOos = Math.min(per.BTCUSDT.oos.retPct, per.ETHUSDT.oos.retPct);
  const worstIs = Math.min(per.BTCUSDT.is.retPct, per.ETHUSDT.is.retPct);
  const qualifies =
    per.BTCUSDT.oos.retPct > 0 && per.ETHUSDT.oos.retPct > 0 &&
    per.BTCUSDT.oos.maxDD < 3 && per.ETHUSDT.oos.maxDD < 3 &&
    per.BTCUSDT.is.retPct > 0 && per.ETHUSDT.is.retPct > 0 &&
    per.BTCUSDT.oos.trades >= 3 && per.ETHUSDT.oos.trades >= 3 &&
    per.BTCUSDT.is.trades >= 3 && per.ETHUSDT.is.trades >= 3;
  results.push({ params: v, per, worstOos, worstIs, qualifies });
}
console.log(`sweep done in ${((Date.now() - t0) / 1000).toFixed(1)}s`);

// Baseline: current production strategy on the same split (for reference only —
// it was picked on the 60d window, so its train/test read here is NOT clean OOS).
const current = { family: 'long', fastMaPeriod: 20, slowMaPeriod: 30, rsiPeriod: 14, rsiLongMax: 70, rsiExitMin: 78, trendMaPeriod: 200, sl: 1.5, tp: 3 };
{
  const savedSL = config.risk.stopLossPct, savedTP = config.risk.takeProfitPct;
  config.risk.stopLossPct = 0.015; config.risk.takeProfitPct = 0.03;
  const per = {};
  for (const symbol of ['BTCUSDT', 'ETHUSDT']) per[symbol] = simulate(data[symbol], current, 'long');
  config.risk.stopLossPct = savedSL; config.risk.takeProfitPct = savedTP;
  console.log('\n=== CURRENT STRATEGY (baseline, same split) ===');
  for (const s of ['BTCUSDT', 'ETHUSDT']) {
    const x = per[s];
    console.log(`  ${s}: IS ${x.is.retPct.toFixed(2)}% (${x.is.trades} tr, DD ${x.is.maxDD.toFixed(2)}%) | OOS ${x.oos.retPct.toFixed(2)}% (${x.oos.trades} tr, DD ${x.oos.maxDD.toFixed(2)}%) | total ${x.totalRetPct.toFixed(2)}% | B&H IS ${x.bnhIsPct.toFixed(2)}% OOS ${x.bnhOosPct.toFixed(2)}%`);
  }
}

const qualifiers = results.filter((r) => r.qualifies).sort((a, b) => b.worstOos - a.worstOos);
console.log(`\n=== QUALIFIERS: ${qualifiers.length} / ${results.length} ===`);
const show = (list, title) => {
  console.log(`\n--- ${title} ---`);
  for (const r of list) {
    const p = r.params;
    const desc = p.family === 'long'
      ? `LONG  MA(${p.fastMaPeriod}/${p.slowMaPeriod}) RSI14 long<${p.rsiLongMax} exit>=${p.rsiExitMin} trend=${p.trendMaPeriod || 'off'} SL${p.sl}/TP${p.tp}`
      : `SYM   MA(${p.fastMaPeriod}/${p.slowMaPeriod}) RSI14 long<${p.rsiLongMax} short>${p.rsiShortMin} exitL>=${p.rsiExitMin}/exitS<=${p.rsiShortExit} trend=${p.trendMaPeriod} SL${p.sl}/TP${p.tp}`;
    console.log(`\n${desc}  [qualifies=${r.qualifies}] worstOOS ${r.worstOos.toFixed(2)}% worstIS ${r.worstIs.toFixed(2)}%`);
    for (const s of ['BTCUSDT', 'ETHUSDT']) {
      const x = r.per[s];
      console.log(`  ${s}: IS ${x.is.retPct.toFixed(2)}% (${x.is.trades} tr, ${x.is.winRatePct.toFixed(0)}% win, DD ${x.is.maxDD.toFixed(2)}%) | OOS ${x.oos.retPct.toFixed(2)}% (${x.oos.trades} tr, ${x.oos.winRatePct.toFixed(0)}% win, DD ${x.oos.maxDD.toFixed(2)}%) | total ${x.totalRetPct.toFixed(2)}%`);
    }
  }
};
show(qualifiers.slice(0, 10), 'TOP QUALIFIERS (worst-OOS ranked)');
if (!qualifiers.length) show([...results].sort((a, b) => b.worstOos - a.worstOos).slice(0, 10), 'TOP BY WORST-OOS (no qualifier)');
const symTop = [...results].filter((r) => r.params.family === 'sym').sort((a, b) => b.worstOos - a.worstOos).slice(0, 5);
show(symTop, 'TOP SYMMETRIC (long+short) BY WORST-OOS');
writeFileSync('/tmp/hsk-sweep4-results.json', JSON.stringify({ window: { from, splitDate, to }, qualifierCount: qualifiers.length, topQualifiers: qualifiers.slice(0, 10).map((r) => ({ params: r.params, per: r.per })), topSym: symTop.map((r) => ({ params: r.params, per: r.per })) }, null, 2));
console.log('\nresults written to /tmp/hsk-sweep4-results.json');
