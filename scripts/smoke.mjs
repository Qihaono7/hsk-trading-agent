// Smoke test: verifies each piece actually runs against live services.
// Usage: npm run smoke        (exit 0 = all pass)
// No real funds, no signing, no wallet — read-only checks + paper math.

import { readFileSync } from 'node:fs';
import { Feed } from '../src/feed.js';
import { Strategy } from '../src/strategy.js';
import { PaperEngine } from '../src/paper.js';
import { ChainMonitor } from '../src/chain.js';

const config = JSON.parse(readFileSync(new URL('../config.json', import.meta.url), 'utf8'));
let pass = 0;
let fail = 0;

async function check(name, fn) {
  try {
    await fn();
    console.log(`PASS  ${name}`);
    pass++;
  } catch (err) {
    console.log(`FAIL  ${name}: ${err.message}`);
    fail++;
  }
}

const feed = new Feed(config);

// 1. Live price feed
await check('feed.getPrice(BTCUSDT) returns a live price', async () => {
  const t = await feed.getPrice('BTCUSDT');
  if (!(t.price > 1000)) throw new Error(`bad price ${t.price}`);
  console.log(`      BTCUSDT $${t.price} via ${t.source}`);
});

// 2. Candles
await check('feed.getCandles(BTCUSDT, 60m, 5) returns ascending candles', async () => {
  const cs = await feed.getCandles('BTCUSDT', 60, 5);
  if (cs.length < 5) throw new Error(`only ${cs.length} candles`);
  for (let i = 1; i < cs.length; i++) if (cs[i].time <= cs[i - 1].time) throw new Error('candles not ascending');
  console.log(`      ${cs.length} candles, last close $${cs[cs.length - 1].close}`);
});

// 3. HashKey symbol check (best effort)
await check('feed.hashkeyCheck(BTCUSDT)', async () => {
  const r = await feed.hashkeyCheck('BTCUSDT');
  if (!r.ok) throw new Error(r.error);
  console.log(`      listed=${r.symbolListed}, serverTime=${r.serverTime}`);
});

// 4. Strategy: RSI math unit checks + crossover LONG / FLAT
//    (RSI gates disabled with thresholds 101 so the cross logic is tested
//    in isolation; RSI itself is unit-tested below. Note: on perfectly flat
//    data RSI is 100 by definition, so production code may emit FLAT there.)
await check('strategy emits LONG on MA cross-up, FLAT on cross-down', async () => {
  const { sma, rsi } = await import('../src/strategy.js');
  if (sma([1, 2, 3, 4, 5], 5) !== 3) throw new Error('sma wrong');
  if (rsi([100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114], 14) !== 100) throw new Error('rsi all-rising should be 100');
  const alt = Array.from({ length: 15 }, (_, i) => (i % 2 === 0 ? 100 : 101));
  const rAlt = rsi(alt, 14);
  if (Math.abs(rAlt - 50) > 1) throw new Error(`rsi alternating should be ~50, got ${rAlt}`);
  const st = new Strategy({ fastMaPeriod: 5, slowMaPeriod: 12, rsiPeriod: 14, rsiLongMax: 101, rsiExitMin: 101 });
  const flat = Array.from({ length: 30 }, (_, i) => ({ time: i, open: 100, high: 100, low: 100, close: 100, volume: 1 }));
  const s0 = st.evaluate(flat);
  if (s0.signal !== 'HOLD') throw new Error(`expected HOLD on flat, got ${s0.signal}`);
  const rising = [...flat];
  [101, 102, 103, 104, 105, 106].forEach((c, i) => rising.push({ time: 30 + i, open: c, high: c, low: c, close: c, volume: 1 }));
  const s1 = st.evaluate(rising);
  if (s1.signal !== 'LONG') throw new Error(`expected LONG, got ${s1.signal} (${s1.reason})`);
  const falling = [...rising];
  [104, 102, 100, 98, 96, 94, 92, 90].forEach((c, i) => falling.push({ time: 36 + i, open: c, high: c, low: c, close: c, volume: 1 }));
  const s2 = st.evaluate(falling);
  if (s2.signal !== 'FLAT') throw new Error(`expected FLAT, got ${s2.signal} (${s2.reason})`);
});

// 5. Paper engine: open, stop-loss, preset
await check('paper engine opens, hits stop-loss, applies preset', async () => {
  const eng = new PaperEngine(config.paper, config.risk, config.riskPresets);
  const now = Date.now();
  const prices = new Map([['BTCUSDT', 60000]]);
  const o = eng.openLong('BTCUSDT', 60000, 2000, now, 'smoke test', prices);
  if (!o.ok) throw new Error(`open rejected: ${o.reason}`);
  if (!eng.positions.has('BTCUSDT')) throw new Error('position missing');
  const closed = eng.checkStops(new Map([['BTCUSDT', 58000]]), now + 1000);
  if (closed.length !== 1) throw new Error('stop-loss did not trigger');
  if (!(closed[0].pnl < 0)) throw new Error('stop-loss trade should lose money');
  const p = eng.applyPreset('low');
  if (!p.ok || eng.risk.maxPositionPct !== 0.1) throw new Error('preset not applied');
  console.log(`      stop-loss pnl $${closed[0].pnl.toFixed(2)}, cash now $${eng.cash.toFixed(2)}`);
});

// 6. HSK Chain testnet RPC
await check('chain monitor polls HSK testnet', async () => {
  const mon = new ChainMonitor(config.chain);
  const r = await mon.poll();
  if (!r.ok) throw new Error(r.error);
  if (r.chainId !== 133 || !(r.blockNumber > 0)) throw new Error(`unexpected chain state ${JSON.stringify(r)}`);
  console.log(`      block #${r.blockNumber}, ${r.txCount} tx, ${r.latencyMs}ms`);
});

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
