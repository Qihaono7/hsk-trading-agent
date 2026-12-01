// HSK Chain on-chain monitor (testnet). Read-only.
// Uses the official public testnet sequencer RPC https://testnet.hsk.xyz
// (verified live 2026-12-01: chainId 0x85 = 133). No wallet, no signing,
// no funds — only eth_blockNumber / eth_getBlock / fee data.

import { ethers } from 'ethers';

export class ChainMonitor {
  constructor(cfg) {
    this.rpcUrl = cfg.rpcUrl;
    this.chainId = cfg.chainId;
    this.provider = new ethers.JsonRpcProvider(this.rpcUrl);
    this.last = { ok: false, error: 'not polled yet' };
    this.history = [];
    this.timer = null;
  }

  async poll() {
    const t0 = Date.now();
    try {
      const [blockNumber, block, feeData] = await Promise.all([
        this.provider.getBlockNumber(),
        this.provider.getBlock('latest'),
        this.provider.getFeeData(),
      ]);
      const result = {
        ok: true,
        chain: 'HSK Chain testnet',
        chainId: this.chainId,
        rpcUrl: this.rpcUrl,
        blockNumber,
        blockTime: block?.timestamp ? new Date(block.timestamp * 1000).toISOString() : null,
        txCount: block?.transactions?.length ?? null,
        gasPriceGwei: feeData?.gasPrice ? Number(ethers.formatUnits(feeData.gasPrice, 'gwei')).toFixed(3) : null,
        latencyMs: Date.now() - t0,
        polledAt: new Date().toISOString(),
      };
      this.last = result;
      this.history.push({ blockNumber, txCount: result.txCount, at: result.polledAt });
      if (this.history.length > 40) this.history.shift();
      return result;
    } catch (err) {
      const result = { ok: false, error: String(err?.message ?? err), polledAt: new Date().toISOString() };
      this.last = result;
      return result;
    }
  }

  start(onUpdate, pollMs = 15000) {
    this.stop();
    this.poll().then(onUpdate).catch(() => {});
    this.timer = setInterval(() => this.poll().then(onUpdate).catch(() => {}), pollMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  getState() {
    return { ...this.last, history: this.history.slice(-20) };
  }
}
