// Strategy: MA crossover + RSI filter, with an optional trend filter.
// LONG entry: fast SMA crosses above slow SMA AND RSI < rsiLongMax
//   AND (trendMaPeriod == 0 OR price >= trend SMA — only trade with the trend).
// FLAT exit:  fast SMA crosses below slow SMA OR RSI >= rsiExitMin.
// Otherwise HOLD. Long/flat only — no shorting.
// Signals are computed on CLOSED candles only; the live price is used for
// stop-loss / take-profit checks inside the paper engine, never for signals.
// trendMaPeriod = 0 disables the trend filter (original behaviour).

export function sma(values, period) {
  if (values.length < period) return null;
  let sum = 0;
  for (let i = values.length - period; i < values.length; i++) sum += values[i];
  return sum / period;
}

export function rsi(closes, period = 14) {
  if (closes.length < period + 1) return null;
  let gain = 0;
  let loss = 0;
  for (let i = closes.length - period; i < closes.length; i++) {
    const d = closes[i] - closes[i - 1];
    if (d >= 0) gain += d;
    else loss -= d;
  }
  const avgGain = gain / period;
  const avgLoss = loss / period;
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export class Strategy {
  constructor(params) {
    this.p = params;
    this.prevFast = null;
    this.prevSlow = null;
  }

  reset() {
    this.prevFast = null;
    this.prevSlow = null;
  }

  /** Evaluate closed candles. Returns { signal, reason, fastMa, slowMa, rsi, price }. */
  evaluate(candles) {
    const { fastMaPeriod, slowMaPeriod, rsiPeriod, rsiLongMax, rsiExitMin, trendMaPeriod = 0 } = this.p;
    const closes = candles.map((c) => c.close);
    const fast = sma(closes, fastMaPeriod);
    const slow = sma(closes, slowMaPeriod);
    const r = rsi(closes, rsiPeriod);
    const price = closes[closes.length - 1];
    const trend = trendMaPeriod > 0 ? sma(closes, trendMaPeriod) : null;
    if (fast === null || slow === null || r === null) {
      return { signal: 'HOLD', reason: 'warming up (not enough candles)', fastMa: fast, slowMa: slow, rsi: r, price };
    }
    // Trend filter needs its own warmup: never trade blind while the trend
    // MA is unknown. (The live agent loads enough candles for this; see agent.js.)
    if (trendMaPeriod > 0 && trend === null) {
      return { signal: 'HOLD', reason: `warming up trend MA${trendMaPeriod}`, fastMa: fast, slowMa: slow, rsi: r, price };
    }
    const crossedUp = this.prevFast !== null && this.prevSlow !== null && this.prevFast <= this.prevSlow && fast > slow;
    const crossedDown = this.prevFast !== null && this.prevSlow !== null && this.prevFast >= this.prevSlow && fast < slow;
    this.prevFast = fast;
    this.prevSlow = slow;

    if (crossedUp && r < rsiLongMax) {
      if (trend !== null && price < trend) {
        return { signal: 'HOLD', reason: `cross up but price $${price.toFixed(2)} below trend MA${trendMaPeriod} $${trend.toFixed(2)} — no trade against the trend`, fastMa: fast, slowMa: slow, rsi: r, price };
      }
      return { signal: 'LONG', reason: `MA${fastMaPeriod} crossed above MA${slowMaPeriod} (RSI ${r.toFixed(1)} < ${rsiLongMax})`, fastMa: fast, slowMa: slow, rsi: r, price };
    }
    if (crossedDown) {
      return { signal: 'FLAT', reason: `MA${fastMaPeriod} crossed below MA${slowMaPeriod}`, fastMa: fast, slowMa: slow, rsi: r, price };
    }
    if (r >= rsiExitMin) {
      return { signal: 'FLAT', reason: `RSI ${r.toFixed(1)} >= ${rsiExitMin} (overbought exit)`, fastMa: fast, slowMa: slow, rsi: r, price };
    }
    return { signal: 'HOLD', reason: `no cross (MA${fastMaPeriod} ${fast.toFixed(2)} vs MA${slowMaPeriod} ${slow.toFixed(2)}, RSI ${r.toFixed(1)})`, fastMa: fast, slowMa: slow, rsi: r, price };
  }
}
