import { createServer } from 'node:http';
import { createMarketNews } from './news.mjs';
import { lstat, readFile, unlink } from 'node:fs/promises';
import { createFleet, discoveryTargets, openAvalonHistory, readJson } from './miners.mjs';
import { kryptexUsdPrices, openKryptex, parseKryptexAccounts } from './kryptex.mjs';
import { openNebWallet, openWallet, parseBitcoinAddress, parseNebAddress } from './wallet.mjs';

const hour = 3600;
const marketNews = createMarketNews();
let market = { price: null, prices: [], quoteAt: null, historyAt: null,
  bch: { price: null, prices: [], quoteAt: null, historyAt: null },
  pearl: { price: null, prices: [], quoteAt: null, historyAt: null },
  neb: { price: null, prices: [], quoteAt: null, historyAt: null } };

function pairData(reply) {
  if (reply.error?.length) throw new Error(reply.error.join(', '));
  const key = Object.keys(reply.result ?? {}).find(key => key !== 'last');
  if (!key) throw new Error('Kraken returned no market data');
  return reply.result[key];
}

async function refreshMarket(history = false) {
  const fetchMarket = query => readJson('https://api.kraken.com/0/public/' + query, 8000);
  const now = Math.floor(Date.now() / 1000);
  const jobs = [];
  function trackKraken(pair, snapshot, update) {
    jobs.push(fetchMarket('Ticker?pair=' + pair).then(result => {
      const price = Number(pairData(result).c[0]);
      if (!(price > 0 && Number.isFinite(price))) throw new Error('Invalid Kraken quote');
      update({ price, quoteAt: Date.now() });
    }));
    if (history || !snapshot.historyAt) {
      const since = Math.floor(now / hour) * hour - 72 * hour;
      jobs.push(fetchMarket('OHLC?pair=' + pair + '&interval=60&since=' + (since - hour)).then(result => {
        const prices = pairData(result).map(row => [Number(row[0]) + hour, Number(row[4])])
          .filter(([closeAt, close]) => closeAt >= since && closeAt <= now && close > 0 && Number.isFinite(close))
          .sort((a, b) => a[0] - b[0]);
        if (prices.length < 2) throw new Error('Incomplete Kraken history');
        update({ prices, historyAt: Date.now() });
      }));
    }
  }
  trackKraken('XBTUSD', market, patch => { market = { ...market, ...patch }; });
  trackKraken('BCHUSD', market.bch, patch => { market.bch = { ...market.bch, ...patch }; });
  const readPearl = range => readJson(
    'https://pool.kryptex.com/api/v1/coin/prl/price/chart?time_range=' + range, 8000).then(kryptexUsdPrices);
  const pearlQuote = readPearl('day').then(prices => {
    const latest = prices.filter(([timestamp]) => timestamp <= now).at(-1);
    if (!latest) throw new Error('Kryptex returned no Pearl quote');
    market = { ...market, pearl: { ...market.pearl, price: latest[1], quoteAt: latest[0] * 1000 } };
  });
  jobs.push(pearlQuote);
  if (history || !market.neb.historyAt) {
    jobs.push(readJson('https://api.coingecko.com/api/v3/coins/neural-engine-byte/market_chart?vs_currency=usd&days=3', 8000)
      .then(data => {
        const prices = kryptexUsdPrices(data.prices.map(([timestamp, price]) => ({ timestamp, price })))
          .filter(([timestamp]) => timestamp >= now - 72 * hour && timestamp <= now + 60);
        if (prices.length < 2) throw new Error('Incomplete NEB price history');
        const [quoteAt, price] = prices.at(-1);
        market = { ...market, neb: { price, prices, quoteAt: quoteAt * 1000, historyAt: Date.now() } };
      }));
  }
  if (history || !market.pearl.historyAt) {
    const since = Math.floor(now / hour) * hour - 72 * hour;
    jobs.push(readPearl('week').then(rows => {
      const prices = rows.filter(([timestamp]) => timestamp >= since && timestamp <= now);
      if (prices.length < 2) throw new Error('Incomplete Pearl price history');
      market = { ...market, pearl: { ...market.pearl, prices, historyAt: Date.now() } };
    }));
  }
  for (const result of await Promise.allSettled(jobs)) {
    if (result.status === 'rejected') console.warn('Market update:', result.reason.message);
  }
}

const socketPath = process.env.MINER_SOCKET_PATH;
if (socketPath) {
  try {
    const existing = await lstat(socketPath);
    if (!existing.isSocket()) throw new Error('MINER_SOCKET_PATH must point to a socket.');
    await unlink(socketPath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}
const port = Number(process.env.PORT || 3248);
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('PORT must be 1024–65535.');
const customPath = process.env.MINER_STATUS_PATH;
if (customPath && !/^\/(?:[a-z0-9_-]+\/)*[a-z0-9_-]+$/i.test(customPath)) {
  throw new Error('MINER_STATUS_PATH must be a local HTTP path such as /api/status.');
}
const targets = discoveryTargets(process.env.MINER_SUBNETS);
const recordAvalonBest = await openAvalonHistory(process.env.AVALON_HISTORY_PATH);
const fleet = createFleet(targets, customPath, readJson, { recordAvalonBest });
const kryptex = await openKryptex(process.env.KRYPTEX_SETTINGS_PATH);
const wallet = await openWallet(process.env.WALLET_SETTINGS_PATH);
const nebWallet = await openNebWallet(process.env.NEB_WALLET_SETTINGS_PATH);
const assets = new Map(await Promise.all([
  ['/', 'index.html', 'text/html'],
  ['/settings', 'settings.html', 'text/html'],
  ['/settings.js', 'settings.js', 'text/javascript'],
  ['/dashboard.js', 'dashboard.js', 'text/javascript'],
  ['/dashboard.css', 'dashboard.css', 'text/css'],
].map(async ([route, file, type]) =>
  [route, { type: type + '; charset=utf-8', body: await readFile(new URL('./public/' + file, import.meta.url)) }])));

let lastManualScan = 0;
createServer(async (request, response) => {
  const { url, method } = request;
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Security-Policy',
    "default-src 'self'; script-src 'self'; style-src 'self'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'");
  function json(status, body) {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(body));
  }
  if (method === 'GET' && url === '/api/health') return json(200, { ok: true });
  if (method === 'GET' && url === '/api/fleet') return json(200, fleet.snapshot());
  if (method === 'GET' && url === '/api/market') return json(200, market);
  if (method === 'GET' && url === '/api/news') return json(200, marketNews.snapshot());
  if (url === '/api/wallet' || url === '/api/neb-wallet') {
    const isNeb = url === '/api/neb-wallet';
    const tracker = isNeb ? nebWallet : wallet;
    const price = () => isNeb ? market.neb.price : market.price;
    if (method === 'GET') return json(200, tracker.snapshot(price()));
    if (method !== 'POST') return json(405, { error: 'Method not allowed.' });
    if (request.headers['x-mining-monitor'] !== url.slice(5)) return json(403, { error: 'Open Settings to edit the wallet.' });
    try {
      let body = '';
      request.setEncoding('utf8');
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        body += chunk;
        if (body.length > 90) {
          request.resume();
          return json(413, { error: 'Enter an address of at most 90 characters.' });
        }
      }
      const address = isNeb ? parseNebAddress(body) : parseBitcoinAddress(body);
      if (!await tracker.configure(address)) return json(409, { error: 'A wallet update is already in progress.' });
      return json(200, tracker.snapshot(price()));
    } catch (error) {
      return json(error.code ? 500 : 400, { error: error.code ? 'Could not save wallet settings.' : error.message });
    }
  }
  if (method === 'GET' && url === '/api/kryptex') return json(200, kryptex.snapshot(market.price));
  if (method === 'POST' && url === '/api/kryptex') {
    if (request.headers['x-mining-monitor'] !== 'kryptex') return json(403, { error: 'Open the dashboard to edit Kryptex settings.' });
    let accounts;
    try {
      let body = '';
      request.setEncoding('utf8');
      for await (const chunk of request.iterator({ destroyOnReturn: false })) {
        body += chunk;
        if (body.length > 2500) {
          request.resume();
          return json(413, { error: 'Enter up to 10 pool accounts.' });
        }
      }
      accounts = parseKryptexAccounts(body);
    } catch (error) {
      return json(400, { error: error.message });
    }
    try {
      if (!await kryptex.configure(accounts)) return json(409, { error: 'A settings update is in progress. Try again.' });
      return json(200, kryptex.snapshot(market.price));
    } catch {
      return json(500, { error: 'Could not save Kryptex settings.' });
    }
  }
  if (method === 'POST' && url === '/api/scan') {
    if (request.headers['x-mining-monitor'] !== 'scan') return json(403, { error: 'Open the dashboard to start discovery.' });
    const now = Date.now();
    if (now - lastManualScan < 10000) return json(429, { error: 'Wait a few seconds before scanning again.' });
    lastManualScan = now;
    // Queue discovery if a refresh is already in progress.
    void fleet.discover();
    return json(202, { accepted: true });
  }
  const asset = assets.get(url);
  if (asset && (method === 'GET' || method === 'HEAD')) {
    response.writeHead(200, { 'Content-Type': asset.type });
    return response.end(method === 'HEAD' ? undefined : asset.body);
  }
  json(404, { error: 'Not found' });
}).listen(socketPath ? { path: socketPath } : { port, host: process.env.BIND_ADDRESS || '0.0.0.0' }, () => {
  console.info('Mining Monitor on ' + (socketPath || 'port ' + port) + ' with ' + targets.length + ' discovery targets');
  void fleet.discover();
  void refreshMarket(true);
  void marketNews.refresh();
  setInterval(() => void marketNews.refresh(), 10 * 60000);
  void kryptex.refresh();
  void wallet.refresh();
  void nebWallet.refresh();
  setInterval(() => void fleet.refresh(), 15000);
  setInterval(() => void kryptex.refresh(), 60000);
  setInterval(() => {
    void wallet.refresh();
    void nebWallet.refresh();
  }, 15000);
  setInterval(() => void fleet.discover(), 5 * 60000);
  let marketTick = 0;
  setInterval(() => void refreshMarket(++marketTick % 5 === 0), 60000);
});
