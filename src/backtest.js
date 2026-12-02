// Backtest runner. Replays the live strategy + paper engine over historical
// candles and reports honest, clearly-labelled BACKTEST statistics.
// BACKTEST != live profit. Past performance does not predict future results.
//
// Usage: node src/backtest.js [SYMBOL] [DAYS] [INTERVAL_MIN]
//   SYMBOL default BTCUSDT, DAYS default 10, INTERVAL_MIN default 60.
//   Coinbase candles are capped at 300 per request, so DAYS*24*60/INTERVAL
//   is fetched in chunks via start/end.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Strategy } from './strategy.js';
import { PaperEngine } from './paper.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));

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
    // [time, low, high, open, close, volume], newest first
    const chunk = rows
      .map(([time, low, high, open, close, volume]) => ({ time: time * 1000, open, high, low, close, volume }))
      .sort((a, b) => a.time - b.time);
    out.unshift(...chunk);
    end = start;
    if (rows.length < want) break;
  }
  return out.slice(-total);
}

export function runBacktest(candles, strategyParams, riskCfg, startingBalance, opts = {}) {
  const strategy = new Strategy(strategyParams);
  const engine = new PaperEngine(
    { startingBalanceUsd: startingBalance, feePct: config.paper.feePct, slippagePct: config.paper.slippagePct },
    riskCfg,
    config.riskPresets,
  );
  let peak = startingBalance;
  let maxDrawdownPct = 0;
  const closes = [];
  // Buy-and-hold benchmark on the SAME candles: $startingBalance of BTC
  // held from the first close to the last close, no fees.
  const firstClose = candles[0].close;
  const series = opts.collectSeries ? [] : null;
  for (let i = 0; i < candles.length; i++) {
    const c = candles[i];
    closes.push(c);
    const prices = new Map([[candles.symbol ?? 'SYM', c.close]]);
    // Intrabar stop / take-profit check using the bar's high/low.
    for (const [symbol, pos] of [...engine.positions]) {
      if (c.low <= pos.stopLoss) engine.closePosition(symbol, pos.stopLoss, c.time, 'BACKTEST STOP_LOSS');
      else if (c.high >= pos.takeProfit) engine.closePosition(symbol, pos.takeProfit, c.time, 'BACKTEST TAKE_PROFIT');
    }
    const evalCandles = closes.slice();
    evalCandles.symbol = candles.symbol;
    const sig = strategy.evaluate(evalCandles);
    const lastPrices = new Map([[candles.symbol ?? 'SYM', c.close]]);
    if (sig.signal === 'LONG' && !engine.positions.has(candles.symbol ?? 'SYM')) {
      engine.openLong(candles.symbol ?? 'SYM', c.close, engine.equity(lastPrices) * riskCfg.maxPositionPct, c.time, sig.reason, lastPrices);
    } else if (sig.signal === 'FLAT' && engine.positions.has(candles.symbol ?? 'SYM')) {
      engine.closePosition(candles.symbol ?? 'SYM', c.close, c.time, sig.reason);
    }
    const eq = engine.equity(lastPrices);
    if (eq > peak) peak = eq;
    const dd = ((peak - eq) / peak) * 100;
    if (dd > maxDrawdownPct) maxDrawdownPct = dd;
    if (series) series.push({ time: c.time, equity: eq, bnhEquity: startingBalance * (c.close / firstClose) });
  }
  const lastPrices = new Map([[candles.symbol ?? 'SYM', candles[candles.length - 1].close]]);
  const finalEquity = engine.equity(lastPrices);
  const closedTrades = engine.trades.filter((t) => t.kind === 'PAPER_CLOSE');
  const wins = closedTrades.filter((t) => (t.pnl ?? 0) > 0).length;
  const bnhFinal = startingBalance * (candles[candles.length - 1].close / firstClose);
  return {
    label: 'BACKTEST (historical simulation — NOT live profit)',
    symbol: candles.symbol,
    bars: candles.length,
    from: new Date(candles[0].time).toISOString(),
    to: new Date(candles[candles.length - 1].time).toISOString(),
    startingBalance,
    finalEquity,
    totalReturnPct: ((finalEquity - startingBalance) / startingBalance) * 100,
    bnhFinalEquity: bnhFinal,
    bnhReturnPct: ((bnhFinal - startingBalance) / startingBalance) * 100,
    trades: closedTrades.length,
    wins,
    winRatePct: closedTrades.length ? (wins / closedTrades.length) * 100 : 0,
    maxDrawdownPct,
    realizedPnl: closedTrades.reduce((s, t) => s + (t.pnl ?? 0), 0),
    ...(series ? { equitySeries: series } : {}),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const exportIdx = args.indexOf('--export');
  const exportPath = exportIdx >= 0 ? args[exportIdx + 1] : null;
  if (exportIdx >= 0) args.splice(exportIdx, 2);
  const symbol = (args[0] ?? 'BTCUSDT').toUpperCase();
  const days = Number(args[1] ?? 10);
  const intervalMin = Number(args[2] ?? 60);
  // Coinbase returns max 300 candles per request; fetchCandlesChunked pages
  // through. The cap is a safety bound only: 252 days of hourly candles is
  // 6048 bars, so it must sit above that (was 1500 = 62.5 days).
  const total = Math.min(10000, Math.floor((days * 24 * 60) / intervalMin));
  // Backtest always uses the STANDARD strategy (config.strategy).
  // demoMode only speeds up the live loop; the backtest is the honest
  // reference for the real strategy.
  const strategyParams = config.strategy;
  console.log(`BACKTEST ${symbol} — last ${days}d, ${intervalMin}m candles, ${total} bars`);
  console.log(`strategy: MA(${strategyParams.fastMaPeriod}/${strategyParams.slowMaPeriod}) + RSI(${strategyParams.rsiPeriod}), demoMode=${config.demoMode}`);
  const candles = await fetchCandlesChunked(symbol, intervalMin, total);
  candles.symbol = symbol;
  console.log(`fetched ${candles.length} candles (${new Date(candles[0].time).toISOString()} .. ${new Date(candles[candles.length - 1].time).toISOString()})`);
  const r = runBacktest(candles, strategyParams, config.risk, config.paper.startingBalanceUsd, { collectSeries: Boolean(exportPath) });
  console.log(JSON.stringify(r, null, 2));
  if (exportPath) {
    const { equitySeries, ...summary } = r;
    writeFileSync(exportPath, JSON.stringify({ ...summary, equitySeries }, null, 2));
    console.log(`equity curve exported: ${exportPath} (${equitySeries.length} points)`);
  }
}

if (process.argv[1]?.endsWith('backtest.js')) {
  main().catch((err) => {
    console.error('backtest failed:', err.message);
    process.exit(1);
  });
}
