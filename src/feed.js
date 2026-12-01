// Market data feed with fallback chain.
// Primary: Coinbase Exchange public REST (no key). Fallbacks: CoinGecko, Kraken.
// HashKey SG REST has no documented public kline/ticker REST endpoint (verified
// 2026-12-01 by reading the full API reference and probing paths), its SIM
// sandbox is Cloudflare-blocked from this host, its public WebSocket delivered
// no data in a 12 s live test, and Binance is geo-blocked here. HashKey
// /api/v1/exchangeInfo is still used for symbol validation (see validateSymbol).
// All prices are LIVE market prices; execution against them is PAPER/SIMULATED.

const HASHKEY_BASE = 'https://api-pro.hashkey.com';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function fetchJson(url, timeoutMs = 10000) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'hsk-trading-agent/1.0' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

// --- Source adapters: each returns { symbol, price, time } or throws. ---

async function coinbaseTicker(symbol, cfg) {
  const product = cfg.coinbaseProducts[symbol];
  if (!product) throw new Error(`no Coinbase product for ${symbol}`);
  const d = await fetchJson(`https://api.exchange.coinbase.com/products/${product}/ticker`);
  const price = Number(d.price);
  if (!Number.isFinite(price) || price <= 0) throw new Error('bad Coinbase price');
  return { symbol, price, time: Date.parse(d.time) || Date.now(), source: 'coinbase' };
}

async function coingeckoTicker(symbol, cfg) {
  const id = cfg.coingeckoIds[symbol];
  if (!id) throw new Error(`no CoinGecko id for ${symbol}`);
  const d = await fetchJson(`https://api.coingecko.com/api/v3/simple/price?ids=${id}&vs_currencies=usd`);
  const price = Number(d?.[id]?.usd);
  if (!Number.isFinite(price) || price <= 0) throw new Error('bad CoinGecko price');
  return { symbol, price, time: Date.now(), source: 'coingecko' };
}

async function krakenTicker(symbol, cfg) {
  const pair = cfg.krakenPairs[symbol];
  if (!pair) throw new Error(`no Kraken pair for ${symbol}`);
  const d = await fetchJson(`https://api.kraken.com/0/public/Ticker?pair=${pair}`);
  if (d.error?.length) throw new Error(`Kraken: ${d.error.join('; ')}`);
  const key = Object.keys(d.result)[0];
  const price = Number(d.result[key].c[0]);
  if (!Number.isFinite(price) || price <= 0) throw new Error('bad Kraken price');
  return { symbol, price, time: Date.now(), source: 'kraken' };
}

const TICKERS = { coinbase: coinbaseTicker, coingecko: coingeckoTicker, kraken: krakenTicker };

// --- Candles: normalized to [{ time, open, high, low, close, volume }] ascending. ---

async function coinbaseCandles(symbol, cfg, minutes, limit) {
  const product = cfg.coinbaseProducts[symbol];
  const granularity = minutes * 60;
  const d = await fetchJson(
    `https://api.exchange.coinbase.com/products/${product}/candles?granularity=${granularity}`,
  );
  if (!Array.isArray(d) || d.length === 0) throw new Error('empty Coinbase candles');
  // Coinbase returns [time, low, high, open, close, volume], newest first.
  return d
    .map(([time, low, high, open, close, volume]) => ({ time: time * 1000, open, high, low, close, volume }))
    .sort((a, b) => a.time - b.time)
    .slice(-limit);
}

async function krakenCandles(symbol, cfg, minutes, limit) {
  const pair = cfg.krakenPairs[symbol];
  const d = await fetchJson(`https://api.kraken.com/0/public/OHLC?pair=${pair}&interval=${minutes}`);
  if (d.error?.length) throw new Error(`Kraken: ${d.error.join('; ')}`);
  const key = Object.keys(d.result).find((k) => k !== 'last');
  const rows = d.result[key];
  if (!Array.isArray(rows) || rows.length === 0) throw new Error('empty Kraken candles');
  // Kraken: [time, open, high, low, close, vwap, volume, count]
  return rows
    .map(([time, open, high, low, close, , volume]) => ({
      time: time * 1000, open: Number(open), high: Number(high), low: Number(low), close: Number(close), volume: Number(volume),
    }))
    .slice(-limit);
}

const CANDLES = { coinbase: coinbaseCandles, kraken: krakenCandles };

export class Feed {
  constructor(cfg) {
    this.cfg = cfg;
    this.sources = cfg.feed?.sources ?? ['coinbase', 'coingecko', 'kraken'];
    this.lastSource = null;
    this.lastError = null;
  }

  /** Live price for one symbol, trying sources in order. */
  async getPrice(symbol) {
    for (const name of this.sources) {
      try {
        const tick = await TICKERS[name](symbol, this.cfg);
        this.lastSource = name;
        this.lastError = null;
        return tick;
      } catch (err) {
        this.lastError = `${name}: ${err.message}`;
      }
    }
    throw new Error(`all price sources failed (last: ${this.lastError})`);
  }

  /** Historical candles for one symbol, trying candle-capable sources in order. */
  async getCandles(symbol, minutes, limit = 200) {
    const candleSources = this.sources.filter((s) => CANDLES[s]);
    for (const name of candleSources) {
      try {
        const candles = await CANDLES[name](symbol, this.cfg, minutes, limit);
        this.lastSource = name;
        this.lastError = null;
        return candles;
      } catch (err) {
        this.lastError = `${name}: ${err.message}`;
      }
    }
    throw new Error(`all candle sources failed (last: ${this.lastError})`);
  }

  /** Best-effort HashKey symbol validation + server time. Never throws. */
  async hashkeyCheck(symbol) {
    try {
      const info = await fetchJson(`${HASHKEY_BASE}/api/v1/exchangeInfo`, 8000);
      const found = Array.isArray(info.symbols) && info.symbols.some((s) => s.symbol === symbol);
      const time = await fetchJson(`${HASHKEY_BASE}/api/v1/time`, 8000);
      return { ok: true, symbolListed: found, serverTime: time.serverTime ?? null };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
}

export { sleep };
