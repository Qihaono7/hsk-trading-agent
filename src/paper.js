// Paper (simulated) execution engine. NO real orders, NO real funds.
// Fills are simulated at the live market price with documented assumptions:
// slippage + fee per fill (see config). Every fill is labelled PAPER.
// Risk controls (all configurable): max position size, per-trade stop-loss,
// take-profit, daily loss limit, max trades/day, cooldown between entries.

export class PaperEngine {
  constructor(paperCfg, riskCfg, presets = {}) {
    this.startingBalance = paperCfg.startingBalanceUsd;
    this.feePct = paperCfg.feePct ?? 0.001;
    this.slippagePct = paperCfg.slippagePct ?? 0.001;
    this.risk = { ...riskCfg };
    this.presets = presets;
    this.cash = this.startingBalance;
    this.positions = new Map(); // symbol -> { qty, entryPrice, entryTime, entryReason, stopLoss, takeProfit }
    this.trades = []; // { id, symbol, side, qty, price, usd, time, reason, pnl?, kind }
    this.equityHistory = [];
    this.paused = false;
    this.lastTradeTime = 0;
    this.dayKey = this.todayKey();
    this.dayStartEquity = this.startingBalance;
    this.realizedToday = 0;
    this.tradesToday = 0;
    this.nextId = 1;
    this.lastPrices = new Map();
  }

  todayKey(d = new Date()) {
    return d.toISOString().slice(0, 10);
  }

  maybeNewDay(nowMs) {
    const k = this.todayKey(new Date(nowMs));
    if (k !== this.dayKey) {
      this.dayKey = k;
      this.dayStartEquity = this.equity(this.lastPrices);
      this.realizedToday = 0;
      this.tradesToday = 0;
    }
  }

  equity(lastPrices) {
    let eq = this.cash;
    for (const [symbol, pos] of this.positions) {
      const p = lastPrices?.get(symbol);
      if (p) eq += pos.qty * p;
    }
    return eq;
  }

  unrealizedPnl(lastPrices) {
    let pnl = 0;
    for (const [symbol, pos] of this.positions) {
      const p = lastPrices?.get(symbol);
      if (p) pnl += pos.qty * (p - pos.entryPrice);
    }
    return pnl;
  }

  canTrade(nowMs) {
    this.maybeNewDay(nowMs);
    if (this.paused) return { ok: false, reason: 'agent paused' };
    if (this.realizedToday <= -this.risk.dailyLossLimitPct * this.dayStartEquity) {
      return { ok: false, reason: `daily loss limit hit (${(this.risk.dailyLossLimitPct * 100).toFixed(1)}% of day-start equity)` };
    }
    if (this.tradesToday >= this.risk.maxTradesPerDay) {
      return { ok: false, reason: `max ${this.risk.maxTradesPerDay} trades/day reached` };
    }
    if (nowMs - this.lastTradeTime < this.risk.cooldownSeconds * 1000) {
      return { ok: false, reason: `cooldown (${this.risk.cooldownSeconds}s between trades)` };
    }
    return { ok: true };
  }

  openLong(symbol, price, usdRequested, nowMs, reason, lastPrices) {
    this.lastPrices = lastPrices;
    const gate = this.canTrade(nowMs);
    if (!gate.ok) return { ok: false, reason: gate.reason };
    if (this.positions.has(symbol)) return { ok: false, reason: `already long ${symbol}` };
    const eq = this.equity(lastPrices);
    const usd = Math.min(usdRequested, this.risk.maxPositionPct * eq, this.cash);
    if (usd < 10) return { ok: false, reason: `position size too small ($${usd.toFixed(2)})` };
    const fillPrice = price * (1 + this.slippagePct);
    const fee = usd * this.feePct;
    const qty = (usd - fee) / fillPrice;
    this.cash -= usd;
    this.positions.set(symbol, {
      qty,
      entryPrice: fillPrice,
      entryTime: nowMs,
      entryReason: reason,
      stopLoss: fillPrice * (1 - this.risk.stopLossPct),
      takeProfit: fillPrice * (1 + this.risk.takeProfitPct),
    });
    this.lastTradeTime = nowMs;
    this.tradesToday += 1;
    const trade = { id: this.nextId++, symbol, side: 'BUY', qty, price: fillPrice, usd, fee, time: nowMs, reason, kind: 'PAPER_OPEN' };
    this.trades.push(trade);
    return { ok: true, trade };
  }

  closePosition(symbol, price, nowMs, reason) {
    this.lastPrices.set(symbol, price);
    const pos = this.positions.get(symbol);
    if (!pos) return { ok: false, reason: `no open position in ${symbol}` };
    const fillPrice = price * (1 - this.slippagePct);
    const proceeds = pos.qty * fillPrice;
    const fee = proceeds * this.feePct;
    const cost = pos.qty * pos.entryPrice;
    const pnl = proceeds - fee - cost;
    this.cash += proceeds - fee;
    this.positions.delete(symbol);
    this.realizedToday += pnl;
    this.lastTradeTime = nowMs;
    this.tradesToday += 1;
    const trade = { id: this.nextId++, symbol, side: 'SELL', qty: pos.qty, price: fillPrice, usd: proceeds, fee, time: nowMs, reason, kind: 'PAPER_CLOSE', pnl };
    this.trades.push(trade);
    return { ok: true, trade };
  }

  /** Check stop-loss / take-profit for all positions at the live price. */
  checkStops(lastPrices, nowMs) {
    this.lastPrices = lastPrices;
    const closed = [];
    for (const [symbol, pos] of [...this.positions]) {
      const price = lastPrices.get(symbol);
      if (!price) continue;
      if (price <= pos.stopLoss) {
        const r = this.closePosition(symbol, price, nowMs, `STOP_LOSS @ $${pos.stopLoss.toFixed(2)}`);
        if (r.ok) closed.push(r.trade);
      } else if (price >= pos.takeProfit) {
        const r = this.closePosition(symbol, price, nowMs, `TAKE_PROFIT @ $${pos.takeProfit.toFixed(2)}`);
        if (r.ok) closed.push(r.trade);
      }
    }
    return closed;
  }

  applyPreset(name) {
    const preset = this.presets[name];
    if (!preset) return { ok: false, reason: `unknown risk preset: ${name} (low|medium|high)` };
    Object.assign(this.risk, preset);
    return { ok: true, risk: { ...this.risk } };
  }

  setMaxPositionPct(pct) {
    if (!(pct > 0 && pct <= 1)) return { ok: false, reason: 'size must be between 0 and 1 (fraction of equity)' };
    this.risk.maxPositionPct = pct;
    return { ok: true, maxPositionPct: pct };
  }

  getState(lastPrices) {
    if (lastPrices) this.lastPrices = lastPrices;
    const eq = this.equity(lastPrices);
    return {
      mode: 'PAPER',
      cash: this.cash,
      equity: eq,
      startingBalance: this.startingBalance,
      totalReturnPct: ((eq - this.startingBalance) / this.startingBalance) * 100,
      unrealizedPnl: this.unrealizedPnl(lastPrices),
      realizedToday: this.realizedToday,
      tradesToday: this.tradesToday,
      dayStartEquity: this.dayStartEquity,
      paused: this.paused,
      risk: { ...this.risk },
      positions: [...this.positions.entries()].map(([symbol, pos]) => ({
        symbol,
        qty: pos.qty,
        entryPrice: pos.entryPrice,
        entryTime: pos.entryTime,
        entryReason: pos.entryReason,
        stopLoss: pos.stopLoss,
        takeProfit: pos.takeProfit,
        lastPrice: lastPrices?.get(symbol) ?? null,
        unrealizedPnl: lastPrices?.get(symbol) ? pos.qty * (lastPrices.get(symbol) - pos.entryPrice) : null,
      })),
      recentTrades: this.trades.slice(-20).reverse(),
      tradeCount: this.trades.length,
    };
  }
}
