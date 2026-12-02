// Agent: wires feed + strategy + paper engine + chain monitor into one loop.
// Live loop: poll prices every feed.pollMs, refresh candles every
// feed.candleRefreshMs, evaluate the strategy on CLOSED candles only,
// execute PAPER trades, enforce stops. Nothing here touches real funds.

import { Feed } from './feed.js';
import { Strategy } from './strategy.js';
import { PaperEngine } from './paper.js';
import { ChainMonitor } from './chain.js';
import { runBacktest } from './backtest.js';

export class Agent {
  constructor(cfg) {
    this.cfg = cfg;
    this.demoMode = !!cfg.demoMode;
    this.params = this.demoMode ? { ...cfg.strategy, ...cfg.demo } : cfg.strategy;
    this.intervalMin = this.params.candleIntervalMinutes;
    this.feed = new Feed(cfg);
    this.paper = new PaperEngine(cfg.paper, cfg.risk, cfg.riskPresets);
    this.chain = new ChainMonitor(cfg.chain);
    this.strategies = new Map();
    this.candles = new Map();
    // Load enough candles for the slowest indicator (trend MA) plus margin;
    // otherwise the trend filter would never have data (see strategy.js).
    this.candleLimit = Math.max(120, (this.params.trendMaPeriod || 0) + 50);
    this.prices = new Map();
    // First live price seen per asset after (re)start — the baseline for the
    // live "since session start" return comparison on the dashboard.
    this.sessionStartPrices = new Map();
    this.lastSignal = new Map();
    this.events = [];
    this.startedAt = Date.now();
    this.timers = [];
    this.running = false;
  }

  log(level, msg) {
    const e = { time: new Date().toISOString(), level, msg };
    this.events.push(e);
    if (this.events.length > 300) this.events.shift();
    console.log(`[${e.time}] [${level}] ${msg}`);
    return e;
  }

  async start() {
    if (this.running) return;
    this.running = true;
    this.log('info', `agent starting (mode=PAPER, demoMode=${this.demoMode}, interval=${this.intervalMin}m, assets=${this.cfg.assets.join(',')})`);
    for (const symbol of this.cfg.assets) {
      this.strategies.set(symbol, new Strategy(this.params));
      try {
        const hk = await this.feed.hashkeyCheck(symbol);
        this.log('info', `HashKey check ${symbol}: ${hk.ok ? `listed=${hk.symbolListed}` : `unavailable (${hk.error})`}`);
      } catch { /* best effort */ }
      try {
        const candles = await this.feed.getCandles(symbol, this.intervalMin, this.candleLimit);
        this.candles.set(symbol, candles);
        this.log('info', `${symbol}: loaded ${candles.length} x ${this.intervalMin}m candles (source=${this.feed.lastSource})`);
      } catch (err) {
        this.log('error', `${symbol}: initial candles failed: ${err.message}`);
      }
    }
    await this.pollPrices();
    this.timers.push(setInterval(() => this.pollPrices().catch((e) => this.log('error', `price poll: ${e.message}`)), this.cfg.feed.pollMs));
    this.timers.push(setInterval(() => this.refreshCandles().catch((e) => this.log('error', `candle refresh: ${e.message}`)), this.cfg.feed.candleRefreshMs));
    this.chain.start((c) => {
      if (c.ok) this.log('chain', `HSK testnet block #${c.blockNumber} (${c.txCount} tx, ${c.latencyMs}ms)`);
      else this.log('error', `HSK chain poll failed: ${c.error}`);
    }, this.cfg.chain.pollMs);
    this.log('info', 'agent running. Type "help" in the chat box for commands.');
  }

  stop() {
    this.running = false;
    for (const t of this.timers) clearInterval(t);
    this.timers = [];
    this.chain.stop();
  }

  async pollPrices() {
    const now = Date.now();
    for (const symbol of this.cfg.assets) {
      try {
        const tick = await this.feed.getPrice(symbol);
        this.prices.set(symbol, tick.price);
        if (!this.sessionStartPrices.has(symbol)) this.sessionStartPrices.set(symbol, tick.price);
      } catch (err) {
        this.log('error', `${symbol}: price fetch failed: ${err.message}`);
      }
    }
    const closed = this.paper.checkStops(this.prices, now);
    for (const t of closed) {
      this.log('trade', `PAPER CLOSE ${t.symbol} ${t.qty.toFixed(6)} @ $${t.price.toFixed(2)} (${t.reason}) pnl $${(t.pnl ?? 0).toFixed(2)}`);
    }
  }

  async refreshCandles() {
    const now = Date.now();
    for (const symbol of this.cfg.assets) {
      try {
        const candles = await this.feed.getCandles(symbol, this.intervalMin, this.candleLimit);
        this.candles.set(symbol, candles);
        const sig = this.strategies.get(symbol).evaluate(candles);
        this.lastSignal.set(symbol, sig);
        const price = this.prices.get(symbol) ?? sig.price;
        if (sig.signal === 'LONG' && !this.paper.positions.has(symbol)) {
          const eq = this.paper.equity(this.prices);
          const r = this.paper.openLong(symbol, price, eq * this.paper.risk.maxPositionPct, now, sig.reason, this.prices);
          if (r.ok) this.log('trade', `PAPER OPEN LONG ${symbol} ${r.trade.qty.toFixed(6)} @ $${r.trade.price.toFixed(2)} ($${r.trade.usd.toFixed(2)}) — ${sig.reason}`);
          else this.log('info', `${symbol}: LONG signal skipped: ${r.reason}`);
        } else if (sig.signal === 'FLAT' && this.paper.positions.has(symbol)) {
          const r = this.paper.closePosition(symbol, price, now, sig.reason);
          if (r.ok) this.log('trade', `PAPER CLOSE ${symbol} ${r.trade.qty.toFixed(6)} @ $${r.trade.price.toFixed(2)} (${sig.reason}) pnl $${(r.trade.pnl ?? 0).toFixed(2)}`);
        } else if (sig.signal !== 'HOLD') {
          this.log('info', `${symbol}: signal ${sig.signal} — ${sig.reason}`);
        }
      } catch (err) {
        this.log('error', `${symbol}: candle refresh failed: ${err.message}`);
      }
    }
  }

  // ---- conversational interface ----
  async handleCommand(raw) {
    const text = (raw ?? '').trim();
    if (!text) return 'Type "help" to see what I can do.';
    const [cmd, ...rest] = text.split(/\s+/);
    const arg = rest.join(' ');
    switch (cmd.toLowerCase()) {
      case 'help':
        return [
          'Commands (all PAPER / simulated — no real funds):',
          '  status              — equity, P&L, open positions, chain',
          '  positions           — open paper positions with stop-loss / take-profit',
          '  trades [n]          — recent paper trades (default 10)',
          '  pause | resume      — halt / resume new entries (stops still checked)',
          '  risk low|medium|high— switch risk preset',
          '  size <pct>          — max position size as % of equity (e.g. size 15)',
          '  buy <SYM> <USD>     — manual paper buy, e.g. buy BTCUSDT 500',
          '  sell <SYM>          — manual paper sell (close position)',
          '  chain               — HSK Chain testnet status',
          '  config              — current strategy + risk settings',
          '  backtest [SYM] [d]  — run backtest, e.g. backtest BTCUSDT 10',
          '  strategy            — explain the strategy in one paragraph',
        ].join('\n');
      case 'status': {
        const s = this.paper.getState(this.prices);
        const lines = [
          `PAPER account — equity $${s.equity.toFixed(2)} (start $${s.startingBalance.toFixed(2)}, ${s.totalReturnPct >= 0 ? '+' : ''}${s.totalReturnPct.toFixed(2)}%)`,
          `Cash $${s.cash.toFixed(2)} | unrealized $${s.unrealizedPnl.toFixed(2)} | realized today $${s.realizedToday.toFixed(2)} | trades today ${s.tradesToday}`,
          `Positions: ${s.positions.length ? s.positions.map((p) => `${p.symbol} ${p.qty.toFixed(6)} @ $${p.entryPrice.toFixed(2)}`).join(', ') : 'none'}`,
          `Prices: ${[...this.prices.entries()].map(([k, v]) => `${k} $${v.toFixed(2)}`).join(' | ') || 'no prices yet'}`,
          `Chain: ${this.chain.last.ok ? `HSK testnet #${this.chain.last.blockNumber}` : 'unavailable'}`,
          `Mode: ${this.demoMode ? 'DEMO (1m candles, MA 5/12 — for demonstration)' : `STANDARD (${this.intervalMin}m candles, MA ${this.params.fastMaPeriod}/${this.params.slowMaPeriod}${this.params.trendMaPeriod ? ` + trend MA${this.params.trendMaPeriod}` : ''})`} | ${this.paper.paused ? 'PAUSED' : 'RUNNING'}`,
        ];
        return lines.join('\n');
      }
      case 'positions': {
        const s = this.paper.getState(this.prices);
        if (!s.positions.length) return 'No open paper positions.';
        return s.positions.map((p) => (
          `${p.symbol}: ${p.qty.toFixed(6)} @ entry $${p.entryPrice.toFixed(2)} | now $${(p.lastPrice ?? 0).toFixed(2)} | uPnL $${(p.unrealizedPnl ?? 0).toFixed(2)} | SL $${p.stopLoss.toFixed(2)} | TP $${p.takeProfit.toFixed(2)} | ${p.entryReason}`
        )).join('\n');
      }
      case 'trades': {
        const n = Number(rest[0] ?? 10) || 10;
        const list = this.paper.trades.slice(-n).reverse();
        if (!list.length) return 'No paper trades yet.';
        return list.map((t) => (
          `#${t.id} ${t.side} ${t.symbol} ${t.qty.toFixed(6)} @ $${t.price.toFixed(2)} ($${t.usd.toFixed(2)}) ${t.pnl !== undefined ? `pnl $${t.pnl.toFixed(2)} ` : ''}[${t.reason}] ${new Date(t.time).toLocaleTimeString()}`
        )).join('\n');
      }
      case 'pause':
        this.paper.paused = true;
        return 'Paused: no new paper entries. Stop-loss / take-profit checks still run.';
      case 'resume':
        this.paper.paused = false;
        return 'Resumed: new paper entries allowed (subject to risk limits).';
      case 'risk': {
        const name = (rest[0] ?? '').toLowerCase();
        const r = this.paper.applyPreset(name);
        return r.ok ? `Risk preset = ${name}: max position ${(r.risk.maxPositionPct * 100).toFixed(0)}% of equity, stop-loss ${(r.risk.stopLossPct * 100).toFixed(1)}%, take-profit ${(r.risk.takeProfitPct * 100).toFixed(1)}%.` : r.reason;
      }
      case 'size': {
        const pct = Number(rest[0]);
        if (!Number.isFinite(pct) || pct <= 0 || pct > 100) return 'Usage: size <pct>  (e.g. size 15 = max 15% of equity per trade)';
        const r = this.paper.setMaxPositionPct(pct / 100);
        return r.ok ? `Max position size set to ${pct}% of equity.` : r.reason;
      }
      case 'buy': {
        const symbol = (rest[0] ?? '').toUpperCase();
        const usd = Number(rest[1]);
        if (!this.cfg.assets.includes(symbol)) return `Unknown asset ${symbol}. Tradable: ${this.cfg.assets.join(', ')}.`;
        if (!Number.isFinite(usd) || usd <= 0) return 'Usage: buy <SYM> <USD>  (e.g. buy BTCUSDT 500)';
        const price = this.prices.get(symbol);
        if (!price) return 'No live price yet — wait a few seconds and retry.';
        const r = this.paper.openLong(symbol, price, usd, Date.now(), 'manual buy (chat)', this.prices);
        return r.ok ? `PAPER BOUGHT ${symbol} ${r.trade.qty.toFixed(6)} @ $${r.trade.price.toFixed(2)} ($${r.trade.usd.toFixed(2)}).` : `Buy rejected: ${r.reason}`;
      }
      case 'sell': {
        const symbol = (rest[0] ?? '').toUpperCase();
        if (!this.cfg.assets.includes(symbol)) return `Unknown asset ${symbol}. Tradable: ${this.cfg.assets.join(', ')}.`;
        const price = this.prices.get(symbol);
        if (!price) return 'No live price yet — wait a few seconds and retry.';
        const r = this.paper.closePosition(symbol, price, Date.now(), 'manual sell (chat)');
        return r.ok ? `PAPER SOLD ${symbol} ${r.trade.qty.toFixed(6)} @ $${r.trade.price.toFixed(2)} — pnl $${(r.trade.pnl ?? 0).toFixed(2)}.` : `Sell rejected: ${r.reason}`;
      }
      case 'chain': {
        const c = this.chain.getState();
        if (!c.ok) return `HSK Chain testnet: unavailable (${c.error ?? 'unknown error'})`;
        return `HSK Chain testnet (chain 133) — block #${c.blockNumber} at ${c.blockTime}, ${c.txCount} tx in latest block, gas ${c.gasPriceGwei} gwei, RPC latency ${c.latencyMs}ms. RPC: ${c.rpcUrl}`;
      }
      case 'config': {
        return [
          `Strategy: MA(${this.params.fastMaPeriod}/${this.params.slowMaPeriod}) crossover + RSI(${this.params.rsiPeriod})${this.params.trendMaPeriod ? ` + trend filter (price must be above MA${this.params.trendMaPeriod})` : ''} on ${this.intervalMin}m closed candles.`,
          `Risk: max position ${(this.paper.risk.maxPositionPct * 100).toFixed(0)}% of equity, stop-loss ${(this.paper.risk.stopLossPct * 100).toFixed(1)}%, take-profit ${(this.paper.risk.takeProfitPct * 100).toFixed(1)}%, daily loss limit ${(this.paper.risk.dailyLossLimitPct * 100).toFixed(1)}%, max ${this.paper.risk.maxTradesPerDay} trades/day, cooldown ${this.paper.risk.cooldownSeconds}s.`,
          `Paper: $${this.paper.startingBalance.toFixed(0)} starting balance, ${(this.paper.feePct * 100).toFixed(1)}% fee + ${(this.paper.slippagePct * 100).toFixed(1)}% slippage assumed per fill.`,
          `Feed: ${this.feed.sources.join(' → ')} (last used: ${this.feed.lastSource ?? 'none yet'}). Chain: HSK testnet via ${this.cfg.chain.rpcUrl}.`,
        ].join('\n');
      }
      case 'backtest': {
        const symbol = (rest[0] ?? 'BTCUSDT').toUpperCase();
        const days = Math.min(30, Math.max(1, Number(rest[1] ?? 10) || 10));
        try {
          const candles = await this.feed.getCandles(symbol, 60, Math.min(300, days * 24));
          candles.symbol = symbol;
          const r = runBacktest(candles, this.cfg.strategy, this.cfg.risk, this.cfg.paper.startingBalanceUsd);
          return [
            `BACKTEST ${symbol} (${r.from.slice(0, 10)} → ${r.to.slice(0, 10)}, ${r.bars} hourly bars) — historical simulation, NOT live profit:`,
            `  final equity $${r.finalEquity.toFixed(2)} (${r.totalReturnPct >= 0 ? '+' : ''}${r.totalReturnPct.toFixed(2)}%) | trades ${r.trades} | win rate ${r.winRatePct.toFixed(1)}% | max drawdown ${r.maxDrawdownPct.toFixed(2)}%`,
          ].join('\n');
        } catch (err) {
          return `Backtest failed: ${err.message}`;
        }
      }
      case 'strategy':
        return `I trade MA crossovers with an RSI filter on closed ${this.intervalMin}m candles: I go LONG (paper) when the fast MA crosses above the slow MA while RSI is below ${this.params.rsiLongMax}${this.params.trendMaPeriod ? ` and the price is above the ${this.params.trendMaPeriod}-hour trend MA — I never buy against the trend` : ''}; I exit when the fast MA crosses back below, when RSI reaches ${this.params.rsiExitMin}, or when a stop-loss / take-profit triggers. Every trade risks at most ${(this.paper.risk.stopLossPct * 100).toFixed(1)}% per position with a daily loss halt at ${(this.paper.risk.dailyLossLimitPct * 100).toFixed(1)}%. All execution is simulated — no real money moves.`;
      default:
        return `Unknown command "${cmd}". Type "help" to see what I can do.`;
    }
  }

  getState() {
    const paper = this.paper.getState(this.prices);
    // Live return comparison, all over the same live session (since start):
    // the paper agent's return vs simply holding each asset. Session numbers
    // are small (minutes of trading) — that is honest; the 1-year backtest
    // carries the returns story, this panel shows the live session only.
    const returns = { since: new Date(this.startedAt).toISOString(), agent: paper.totalReturnPct };
    for (const symbol of this.cfg.assets) {
      const start = this.sessionStartPrices.get(symbol);
      const now = this.prices.get(symbol);
      returns[symbol] = (start && now) ? ((now - start) / start) * 100 : null;
    }
    return {
      mode: 'PAPER — simulated trading only, no real funds',
      demoMode: this.demoMode,
      uptimeSec: Math.floor((Date.now() - this.startedAt) / 1000),
      assets: this.cfg.assets,
      prices: Object.fromEntries(this.prices),
      returns,
      feedSource: this.feed.lastSource,
      strategy: Object.fromEntries([...this.lastSignal.entries()].map(([k, v]) => [k, v])),
      paper,
      chain: this.chain.getState(),
      events: this.events.slice(-50).reverse(),
      startedAt: new Date(this.startedAt).toISOString(),
    };
  }
}
