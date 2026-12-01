import assert from 'node:assert/strict';
import { test } from 'node:test';
import { kryptexUsdPrices, openKryptex, parseKryptexAccounts } from './kryptex.mjs';

test('normalizes the Kryptex chart to ordered USD prices with Unix seconds', () => {
  assert.deepEqual(kryptexUsdPrices([
    { timestamp: 7200000, price: 1.74 }, { timestamp: 3600000, price: 1.63 },
    { timestamp: 7200000, price: 1.75 }, { timestamp: 10800000, price: 0 },
  ]), [[3600, 1.63], [7200, 1.75]]);
});

test('validates and deduplicates Kryptex pool accounts', () => {
  assert.deepEqual([...parseKryptexAccounts('BTC k123\nbtc k123\nbch bitcoincash:qexample').keys()],
    ['btc k123', 'bch bitcoincash:qexample']);
  assert.throws(() => parseKryptexAccounts('btc https://example.com/'));
  assert.throws(() => parseKryptexAccounts('../btc k123'));
});

test('reads worker metrics and estimates 30-day USD revenue using the latest valid quote', async () => {
  const requested = [];
  let unavailable = false;
  const monitor = await openKryptex(null, async url => {
    requested.push(url);
    if (url.endsWith('/pool/info')) return { ticker: 'btc', estimated_profit_day: 4e-19 };
    if (url.endsWith('/price/chart?time_range=day')) {
      return [{ timestamp: 200, price: 60000 }, { timestamp: 100, price: 59000 }, { timestamp: 300, price: 0 }];
    }
    if (unavailable) throw new Error('Pool unavailable');
    if (url.endsWith('?page=1')) return {
      count: 2,
      results: [{ worker: 'rig', scheme: 'pps', avg_hashrate_30m: '1250000000000',
        avg_hashrate_3h: '1500000000000', valid: 75, invalid: 0, stale: 11, miner: 'private-id' }],
    };
    return { count: 2, results: [{ worker: 'other', hashrate: 0, shares: 0 }] };
  });
  await monitor.configure(parseKryptexAccounts('btc k123'));
  await monitor.refresh();
  const { workers } = monitor.snapshot();
  assert.equal(workers.length, 2);
  assert.deepEqual({ ...workers[0], monthlyRevenueUsd: workers[0].monthlyRevenueUsd.toFixed(2) }, {
    worker: 'rig', coin: 'BTC', scheme: 'PPS', hashrate: 1250000000000,
    monthlyRevenueUsd: '0.90', accepted: 75, rejected: 0, stale: false,
  });
  assert.equal(workers[1].accepted, 0);
  assert.equal(workers[1].rejected, null);
  assert.equal(workers[1].monthlyRevenueUsd, 0);
  assert.ok(requested.some(url => url.endsWith('/k123?page=2')));
  unavailable = true;
  await monitor.refresh();
  assert.equal(monitor.snapshot().failed, 1);
  assert.equal(monitor.snapshot().workers[0].stale, true);
  await monitor.configure(parseKryptexAccounts(''));
  assert.deepEqual(monitor.snapshot().workers, []);
});

test('keeps worker metrics available when the USD price lookup fails', async () => {
  const monitor = await openKryptex(null, async url => {
    if (url.includes('/price/chart')) throw new Error('Quote unavailable');
    if (url.endsWith('/pool/info')) return { ticker: 'bch', estimated_profit_day: 4e-19 };
    return { results: [{ worker: 'rig', hashrate: 1e12, valid: 75, invalid: 2 }] };
  });
  await monitor.configure(parseKryptexAccounts('bch example'));
  await monitor.refresh();
  const [worker] = monitor.snapshot().workers;
  assert.equal(worker.monthlyRevenueUsd, null);
  assert.equal(worker.accepted, 75);
  assert.equal(worker.rejected, 2);
  assert.equal(monitor.snapshot().failed, 0);
});

test('converts pool balances to BTC and USD even when no workers are active', async () => {
  const monitor = await openKryptex(null, async url => {
    if (url.endsWith('/balance/first')) return { total: '0.0001', confirmed: 0 };
    if (url.endsWith('/balance/second')) return { total: 0.0002 };
    if (url.endsWith('/balance/unavailable')) throw new Error('Balance unavailable');
    if (url.endsWith('/balance/pearl')) return { total: 12 };
    if (url.includes('/coin/prl/price/chart')) return [{ timestamp: 1000, price: 2 }];
    return { results: [] };
  });
  await monitor.configure(parseKryptexAccounts('btc first\nbtc second\nbtc unavailable\nprl pearl'));
  await monitor.refresh();
  const { workers, balance } = monitor.snapshot(60000);
  assert.deepEqual(workers, []);
  assert.equal(balance.btc.toFixed(8), '0.00070000');
  assert.equal(balance.usd, 42);
  assert.equal(balance.incomplete, true);
  const withoutBitcoinQuote = monitor.snapshot().balance;
  assert.equal(withoutBitcoinQuote.btc.toFixed(8), '0.00030000');
  assert.equal(withoutBitcoinQuote.usd, 24);
});
