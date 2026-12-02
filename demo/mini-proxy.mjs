// Minimal HTTP forward proxy for the demo: forwards absolute-URI GETs to the
// target host. Only used so Chrome can reach the local dashboard through a
// proxy (Local Network Access checks do not apply to proxied requests).
import http from 'node:http';
import net from 'node:net';

const proxy = http.createServer((req, res) => {
  let target;
  try {
    target = new URL(req.url);
  } catch {
    res.writeHead(400); res.end('bad url'); return;
  }
  // A browser tab closing mid-response raises EPIPE on these sockets; swallow
  // it per-socket instead of letting it kill the proxy process.
  req.on('error', () => {});
  res.on('error', () => {});
  const headers = { ...req.headers };
  delete headers['proxy-connection'];
  delete headers['proxy-authorization'];
  const fwd = http.request(
    { hostname: target.hostname, port: target.port || 80, path: target.pathname + target.search, method: req.method, headers },
    (up) => { up.on('error', () => { try { res.end(); } catch { /* already gone */ } }); res.writeHead(up.statusCode, up.headers); up.pipe(res); },
  );
  fwd.on('error', (e) => { try { res.writeHead(502); res.end('proxy error: ' + e.message); } catch { /* already gone */ } });
  req.pipe(fwd);
});
proxy.on('connect', (req, socket) => {
  // CONNECT tunneling (not needed for http:// dashboard, but cheap to support)
  const [host, port] = req.url.split(':');
  socket.on('error', () => {});
  const s = net.connect(Number(port), host, () => {
    socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
    s.pipe(socket); socket.pipe(s);
  });
  s.on('error', () => socket.end());
});
proxy.listen(18081, '127.0.0.1', () => console.log('proxy on 127.0.0.1:18081'));
