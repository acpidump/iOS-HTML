#!/usr/bin/env node
// Chromium back end for the Safari app in ios26-demo.html.
// Runs headless Chromium (Playwright), streams each tab's screen to the page over
// Server-Sent Events and forwards taps, scrolling and typing back to the real page.
//
//   npm install && npx playwright install chromium
//   node server.js            ->  open http://localhost:3000
//
// Env: PORT (3000), HOST (127.0.0.1; use 0.0.0.0 when hosting), SERVER_TOKEN (if set, every
//      request needs ?token=...), ALLOW_LOCAL=1 (allow localhost/private addresses),
//      SEARCH_URL (use %s for the query),
//      USER_AGENT, HTTPS_PROXY (used for the browser if set), INSECURE_TLS=1
const http = require('http'), fs = require('fs'), path = require('path');
let chromium;
try { ({ chromium } = require('playwright')); }
catch (e) { console.error('Missing dependency. Run:  npm install && npx playwright install chromium'); process.exit(1); }

const PORT = +process.env.PORT || 3000, HOST = process.env.HOST || '127.0.0.1';
// serve the demo page whatever it is called (ios26-demo.html, iOS.html, index.html, ...)
const HTML = (() => {
  for (const n of ['ios26-demo.html', 'iOS.html', 'index.html']) { const f = path.join(__dirname, n); if (fs.existsSync(f)) return f; }
  const any = fs.readdirSync(__dirname).find(n => /\.html?$/i.test(n));
  return path.join(__dirname, any || 'index.html');
})();
const TOKEN = process.env.SERVER_TOKEN || '', ALLOW_LOCAL = process.env.ALLOW_LOCAL === '1';
const SEARCH = process.env.SEARCH_URL || 'https://duckduckgo.com/?q=%s';
const UA = process.env.USER_AGENT || 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1';

let browser = null; const ctxs = {}; const tabs = new Map();

async function getBrowser() {
  if (browser && browser.isConnected()) return browser;
  const opts = { headless: true, args: ['--disable-blink-features=AutomationControlled', ...(process.getuid && process.getuid() === 0 ? ['--no-sandbox'] : [])] };
  const px = process.env.HTTPS_PROXY || process.env.https_proxy;
  if (px) { try { const u = new URL(px); opts.proxy = { server: u.protocol + '//' + u.host, bypass: 'localhost,127.0.0.1,[::1]', ...(u.username ? { username: decodeURIComponent(u.username), password: decodeURIComponent(u.password) } : {}) }; } catch {} }
  browser = await chromium.launch(opts);
  browser.on('disconnected', () => { browser = null; for (const k in ctxs) delete ctxs[k]; tabs.clear(); });
  return browser;
}
async function getCtx(priv) {
  const k = priv ? 'p' : 'n';
  if (ctxs[k]) return ctxs[k];
  const b = await getBrowser();
  const c = await b.newContext({ viewport: { width: 393, height: 722 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA, locale: 'en-US', ignoreHTTPSErrors: !!process.env.INSECURE_TLS });
  // keep everything in one tab: window.open and target=_blank navigate in place
  await c.addInitScript(() => {
    window.open = u => { if (u) location.href = u; return null; };
    document.addEventListener('click', e => { const a = e.target && e.target.closest && e.target.closest('a[target]'); if (a) a.target = '_self'; }, true);
  });
  c.on('close', () => { delete ctxs[k]; });
  return (ctxs[k] = c);
}

function send(T, obj) { const d = 'data: ' + JSON.stringify(obj) + '\n\n'; for (const r of T.clients) r.write(d); }

async function makeTab(id, { w, h, priv }) {
  const ctx = await getCtx(priv), page = await ctx.newPage();
  await page.setViewportSize({ width: w, height: h });
  const cdp = await ctx.newCDPSession(page);
  const T = { id, page, cdp, clients: new Set(), frame: null, last: '', ld: false, errUrl: '', seen: Date.now() };
  await cdp.send('Page.enable');
  cdp.on('Page.screencastFrame', async f => {
    T.frame = f.data; if (T.clients.size) send(T, { f: f.data });
    try { await cdp.send('Page.screencastFrameAck', { sessionId: f.sessionId }); } catch {}
  });
  cdp.on('Page.frameStartedLoading', () => { T.ld = true; });
  cdp.on('Page.frameStoppedLoading', () => { T.ld = false; });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 72, maxWidth: w * 2, maxHeight: h * 2, everyNthFrame: 1 });
  T.timer = setInterval(() => poll(T), 400);
  page.on('close', () => { clearInterval(T.timer); tabs.delete(id); for (const r of T.clients) r.end(); });
  tabs.set(id, T); return T;
}

async function poll(T) {
  if (!T.clients.size) return;
  try {
    const h = await T.cdp.send('Page.getNavigationHistory');
    const e = await T.page.evaluate(() => {
      const a = document.activeElement, bad = ['button', 'checkbox', 'radio', 'submit', 'range', 'color', 'file', 'image', 'reset'];
      return { t: document.title, ed: !!a && (a.isContentEditable || a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !bad.includes((a.type || '').toLowerCase()))) };
    }).catch(() => ({ t: '', ed: false }));
    const cur = h.entries[h.currentIndex];
    const m = { url: T.errUrl || (cur && cur.url) || '', title: T.errUrl ? 'Cannot Open Page' : (e.t || ''), cb: h.currentIndex > 0, cf: h.currentIndex < h.entries.length - 1, ld: T.ld, ed: e.ed };
    const s = JSON.stringify(m);
    if (s !== T.last) { T.last = s; send(T, { m }); }
  } catch {}
}

function normalize(q) {
  q = String(q || '').trim(); if (!q) return null;
  if (/^https?:\/\//i.test(q)) return q;
  if (/^about:blank$/i.test(q)) return q;
  if (/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(q) && !/\s/.test(q)) return null;           // block file:, chrome:, javascript: ...
  if (!/\s/.test(q) && /^(localhost|\d{1,3}(\.\d{1,3}){3}|[\w-]+(\.[\w-]+)+)(:\d+)?([/?#]\S*)?$/i.test(q))
    return (/^(localhost|\d{1,3}(\.\d{1,3}){3})/i.test(q) ? 'http://' : 'https://') + q;
  return SEARCH.replace('%s', encodeURIComponent(q));
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const errPage = (url, msg) => `<!doctype html><meta name=viewport content="width=device-width,initial-scale=1"><body style="margin:0;font:16px -apple-system,system-ui,sans-serif;background:#f2f2f7;color:#000;display:flex;min-height:100vh;align-items:center;justify-content:center;text-align:center"><div style="padding:30px;max-width:320px"><div style="font-size:44px">⚠️</div><h2 style="margin:12px 0 8px">Safari Cannot Open the Page</h2><p style="color:#6d6d72;margin:0 0 6px">${esc(/ERR_NAME_NOT_RESOLVED/.test(msg) ? 'The server cannot be found.' : /ERR_CONNECTION_REFUSED/.test(msg) ? 'The server refused the connection.' : /Timeout/i.test(msg) ? 'The server took too long to respond.' : 'The page could not be loaded.')}</p><p style="color:#8e8e93;font-size:12px;word-break:break-all">${esc(url)}</p></div>`;

function isPrivate(url) {
  let h; try { h = new URL(url).hostname.toLowerCase(); } catch { return true; }
  return /^(localhost|.*\.local|.*\.internal|metadata\.google\.internal)$/.test(h) || /^\[?(::1?|fe80|fc|fd)/i.test(h) ||
    /^(0\.|10\.|127\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(h);
}
async function nav(T, url) {
  T.errUrl = '';
  try { await T.page.goto(url, { waitUntil: 'commit', timeout: 30000 }); }
  catch (e) {
    if (/ERR_ABORTED|interrupted by another navigation/.test(e.message)) return;
    T.errUrl = url; await T.page.goto('about:blank').catch(() => {}); await T.page.setContent(errPage(url, e.message)).catch(() => {});
  }
}

async function input(T, b) {
  const p = T.page;
  if (b.type === 'tap') await p.touchscreen.tap(+b.x, +b.y);
  else if (b.type === 'wheel') { await p.mouse.move(+b.x || 200, +b.y || 300); await p.mouse.wheel(+b.dx || 0, +b.dy || 0); }
  else if (b.type === 'text') await p.keyboard.insertText(String(b.text));
  else if (b.type === 'key') await p.keyboard.press(String(b.key));
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS' };
const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json', ...CORS }); res.end(JSON.stringify(o)); };
const body = req => new Promise(r => { let d = ''; req.on('data', c => { d += c; if (d.length > 65536) req.destroy(); }); req.on('end', () => { try { r(JSON.parse(d || '{}')); } catch { r({}); } }); });

const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x');
  if (req.method === 'OPTIONS') { res.writeHead(204, CORS); return res.end(); }
  if (TOKEN && u.pathname !== '/api/ping' && u.searchParams.get('token') !== TOKEN) { res.writeHead(401, { 'content-type': 'text/plain', ...CORS }); return res.end('Unauthorized: open this page with ?token=YOUR_TOKEN'); }
  try {
    if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/ios26-demo.html')) {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...CORS }); return fs.createReadStream(HTML).pipe(res);
    }
    if (req.method === 'GET' && u.pathname === '/api/ping') return json(res, 200, { ok: 'chromium-safari' });
    if (req.method === 'GET' && u.pathname === '/api/stream') {
      const T = tabs.get(u.searchParams.get('id')); if (!T) { res.writeHead(404, CORS); return res.end(); }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive', ...CORS });
      T.clients.add(res); T.seen = Date.now(); T.last = '';
      if (T.frame) res.write('data: ' + JSON.stringify({ f: T.frame }) + '\n\n');
      const hb = setInterval(() => res.write(': hb\n\n'), 15000);
      req.on('close', () => { clearInterval(hb); T.clients.delete(res); T.seen = Date.now(); });
      return;
    }
    if (req.method === 'POST' && u.pathname.startsWith('/api/')) {
      const b = await body(req), id = String(b.id || ''), op = u.pathname.slice(5);
      if (!/^[\w-]{1,40}$/.test(id)) return json(res, 400, { error: 'bad id' });
      if (op === 'nav') {
        const url = normalize(b.url); if (!url) return json(res, 400, { error: 'bad url' });
        if (!ALLOW_LOCAL && isPrivate(url)) return json(res, 400, { error: 'private addresses are blocked' });
        let T = tabs.get(id);
        if (!T) T = await makeTab(id, { w: Math.max(200, Math.min(1200, +b.w || 393)), h: Math.max(200, Math.min(2000, +b.h || 722)), priv: !!b.priv });
        T.seen = Date.now(); await nav(T, url); return json(res, 200, { url });
      }
      const T = tabs.get(id); if (!T) return json(res, 404, { error: 'no tab' });
      T.seen = Date.now();
      if (op === 'input') { await input(T, b); return json(res, 200, {}); }
      if (op === 'back') { await T.page.goBack({ waitUntil: 'commit' }).catch(() => {}); T.errUrl = ''; return json(res, 200, {}); }
      if (op === 'forward') { await T.page.goForward({ waitUntil: 'commit' }).catch(() => {}); T.errUrl = ''; return json(res, 200, {}); }
      if (op === 'reload') { if (T.errUrl) await nav(T, T.errUrl); else await T.page.reload({ waitUntil: 'commit' }).catch(() => {}); return json(res, 200, {}); }
      if (op === 'close') { await T.page.close().catch(() => {}); return json(res, 200, {}); }
    }
    res.writeHead(404, CORS); res.end();
  } catch (e) { console.error(e.message); try { json(res, 500, { error: e.message }); } catch {} }
});

// close tabs nobody has watched for 10 minutes
setInterval(() => { for (const T of tabs.values()) if (!T.clients.size && Date.now() - T.seen > 600000) T.page.close().catch(() => {}); }, 60000);
process.on('SIGINT', async () => { try { if (browser) await browser.close(); } catch {} process.exit(0); });
server.listen(PORT, HOST, () => console.log(`Chromium Safari ready: http://${HOST === '0.0.0.0' ? 'localhost' : HOST}:${PORT}`));
