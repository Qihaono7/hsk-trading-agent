// HTTP server: dashboard UI + JSON API + conversational chat endpoint.
// Serves public/index.html, GET /api/state, POST /api/chat { message }.
// No external dependencies (Node built-ins only). Binds 127.0.0.1 by default.

import http from 'node:http';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Agent } from './agent.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(ROOT, 'config.json'), 'utf8'));
const INDEX_HTML = readFileSync(join(ROOT, 'public', 'index.html'), 'utf8');

const agent = new Agent(config);

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk) => { data += chunk; if (data.length > 10000) req.destroy(); });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);
    if (req.method === 'GET' && url.pathname === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Length': Buffer.byteLength(INDEX_HTML) });
      res.end(INDEX_HTML);
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/state') {
      sendJson(res, 200, agent.getState());
      return;
    }
    if (req.method === 'GET' && url.pathname === '/api/health') {
      sendJson(res, 200, { ok: true, mode: 'PAPER', uptimeSec: Math.floor((Date.now() - agent.startedAt) / 1000) });
      return;
    }
    if (req.method === 'POST' && url.pathname === '/api/chat') {
      const body = JSON.parse((await readBody(req)) || '{}');
      const reply = await agent.handleCommand(String(body.message ?? ''));
      sendJson(res, 200, { reply });
      return;
    }
    sendJson(res, 404, { error: 'not found' });
  } catch (err) {
    console.error('server error:', err);
    sendJson(res, 500, { error: String(err?.message ?? err) });
  }
});

const { host, port } = config.server;
server.listen(port, host, async () => {
  console.log(`HSK Trading Agent dashboard: http://${host}:${port}/  (PAPER mode — no real funds)`);
  try {
    await agent.start();
  } catch (err) {
    console.error('agent failed to start:', err);
  }
});

process.on('SIGINT', () => {
  console.log('\nshutting down…');
  agent.stop();
  server.close(() => process.exit(0));
});
