import { readFile, rename, writeFile } from 'node:fs/promises';
import { readJson } from './miners.mjs';

const baseUrl = 'https://pool.kryptex.com';

export function parseKryptexAccounts(text) {
  if (typeof text !== 'string' || text.length > 2500) throw new Error('Enter up to 10 pool accounts.');
  const accounts = new Map();
  for (const line of text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)) {
    const [coin, address, extra] = line.split(/\s+/);
    if (extra || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/i.test(coin) || coin.length > 24 ||
        !address || !/^[a-z0-9][a-z0-9:_-]{0,159}$/i.test(address)) {
      throw new Error('Use one coin and wallet address or Kryptex mining ID per line.');
    }
    const slug = coin.toLowerCase();
    accounts.set(slug + ' ' + address, { coin: slug, address });
  }
  if (accounts.size > 10) throw new Error('Enter up to 10 pool accounts.');
  return accounts;
}

function nonNegative(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) return null;
  const reading = Number(value);
  return Number.isFinite(reading) && reading >= 0 ? reading : null;
}
const shareCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

export function kryptexUsdPrices(points) {
  const prices = new Map();
  for (const point of Array.isArray(points) ? points : []) {
    const timestamp = nonNegative(point?.timestamp);
    const quote = nonNegative(point?.price);
    if (timestamp > 0 && quote > 0) prices.set(timestamp / 1000, quote);
  }
  return [...prices].sort(([a], [b]) => a - b);
}

async function readWorkers(account, request) {
  const { coin, address } = account;
  const endpoint = '/' + coin + '/api/v3/miner/workers/' + encodeURIComponent(address);
  const workers = [];
  for (let page = 1; page <= 20; page++) {
    const data = await request(endpoint + '?page=' + page);
    if (!Array.isArray(data?.results)) throw new Error('Invalid worker response');
    workers.push(...data.results);
    if (!data.results.length || !(data.next || Number.isSafeInteger(data.count) && workers.length < data.count)) {
      return workers;
    }
  }
  throw new Error('Worker pagination limit exceeded');
}

export async function openKryptex(path, probe = readJson) {
  let accounts = new Map();
  if (path) {
    try {
      accounts = parseKryptexAccounts(await readFile(path, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('Could not load Kryptex settings:', error.message);
    }
  }
  let readings = new Map();
  let balances = new Map();
  let pending;
  let saving = false;
  const request = route => probe(baseUrl + route, 8000, 512 * 1024);

  function snapshot(btcUsd = null) {
    const balance = { btc: null, usd: null, incomplete: false };
    for (const [key, account] of accounts) {
      const { amount = null, priceUsd = null } = balances.get(key) ?? {};
      const price = account.coin === 'btc' ? btcUsd : priceUsd;
      const usd = amount === 0 ? 0 : amount === null || price === null ? null : amount * price;
      const btc = account.coin === 'btc' ? amount : usd === 0 ? 0
        : usd === null || !(btcUsd > 0) ? null : usd / btcUsd;
      if (btc !== null) balance.btc = (balance.btc ?? 0) + btc;
      if (usd !== null) balance.usd = (balance.usd ?? 0) + usd;
      if (btc === null || usd === null) balance.incomplete = true;
    }
    return {
      configuration: [...accounts.keys()].join('\n'),
      loading: Boolean(pending),
      workers: [...readings.values()].flatMap(reading => reading.workers),
      balance,
      failed: [...readings.values()].filter(reading => reading.failed).length,
    };
  }

  function refresh() {
    if (!accounts.size || pending) return pending;
    const current = accounts;
    const poolInfo = new Map([...new Set([...current.values()].map(account => account.coin))]
      .map(coin => [coin, Promise.all([
        request('/' + coin + '/api/v1/pool/info').catch(() => null),
        request('/api/v1/coin/' + coin + '/price/chart?time_range=day').catch(() => null),
      ])]));
    const balanceRequests = [...current].map(async ([key, account]) => {
      const route = '/' + account.coin + '/api/v1/miner/balance/' + encodeURIComponent(account.address);
      const [balance, [, prices]] = await Promise.all([request(route).catch(() => null), poolInfo.get(account.coin)]);
      const priceUsd = kryptexUsdPrices(prices).at(-1)?.[1] ?? null;
      if (accounts === current) balances.set(key, { priceUsd, amount: nonNegative(balance?.total) });
    });
    const workerRequests = [...current].map(async ([key, account]) => {
      try {
        const [rows, [pool, prices]] = await Promise.all([readWorkers(account, request), poolInfo.get(account.coin)]);
        const rate = nonNegative(pool?.estimated_profit_day);
        const priceUsd = kryptexUsdPrices(prices).at(-1)?.[1] ?? null;
        const currency = typeof pool?.ticker === 'string' ? pool.ticker.toUpperCase() : account.coin.toUpperCase();
        const workers = rows.filter(row => typeof row?.worker === 'string').map(row => {
          const hashrate = nonNegative(row.avg_hashrate_30m) ?? nonNegative(row.hashrate) ??
            nonNegative(row.avg_hashrate_3h) ?? nonNegative(row.avg_hashrate_24h);
          const monthlyRevenueUsd = rate === null || hashrate === null || priceUsd === null
            ? null : nonNegative(hashrate * rate * priceUsd * 30);
          return {
            worker: row.worker,
            coin: currency,
            scheme: typeof row.scheme === 'string' ? row.scheme.toUpperCase() : null,
            hashrate,
            monthlyRevenueUsd,
            accepted: shareCount(row.valid ?? row.accepted_shares ?? row.shares_accepted ?? row.accepted ?? row.shares),
            rejected: shareCount(row.invalid ?? row.rejected_shares ?? row.shares_rejected ?? row.rejected),
            stale: false,
          };
        });
        if (accounts === current) readings.set(key, { workers, failed: false });
      } catch {
        if (accounts === current) {
          const workers = (readings.get(key)?.workers ?? []).map(worker => ({ ...worker, stale: true }));
          readings.set(key, { workers, failed: true });
        }
      }
    });
    pending = Promise.all([...balanceRequests, ...workerRequests]).finally(() => {
      if (accounts === current) pending = null;
    });
    return pending;
  }

  async function configure(next) {
    if (saving) return false;
    saving = true;
    try {
      if (path) {
        await writeFile(path + '.tmp', [...next.keys()].join('\n'), { mode: 0o600 });
        await rename(path + '.tmp', path);
      }
      accounts = next;
      readings = new Map();
      balances = new Map();
      pending = null;
      void refresh();
      return true;
    } finally {
      saving = false;
    }
  }

  return { configure, refresh, snapshot };
}
