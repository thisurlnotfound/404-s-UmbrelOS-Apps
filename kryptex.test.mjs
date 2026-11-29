import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openKryptex, parseKryptexAccounts } from './kryptex.mjs';

test('validates and deduplicates Kryptex pool accounts', () => {
  assert.deepEqual([...parseKryptexAccounts('BTC k123\nbtc k123\nbch bitcoincash:qexample').keys()],
    ['btc k123', 'bch bitcoincash:qexample']);
  assert.throws(() => parseKryptexAccounts('btc https://example.com/'));
  assert.throws(() => parseKryptexAccounts('../btc k123'));
});

test('reads live-schema hashrate and share counts and estimates daily coin revenue', async () => {
  const requested = [];
  let unavailable = false;
  const monitor = await openKryptex(null, async url => {
    requested.push(url);
    if (url.endsWith('/pool/info')) return { ticker: 'btc', estimated_profit_day: 4e-19 };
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
  assert.deepEqual(workers[0], {
    worker: 'rig', coin: 'BTC', scheme: 'PPS', hashrate: 1250000000000,
    estimate: 0.0000005, accepted: 75, rejected: 0, stale: false,
  });
  assert.equal(workers[1].accepted, 0);
  assert.equal(workers[1].rejected, null);
  assert.equal(workers[1].estimate, 0);
  assert.ok(requested.some(url => url.endsWith('/k123?page=2')));
  unavailable = true;
  await monitor.refresh();
  assert.equal(monitor.snapshot().failed, 1);
  assert.equal(monitor.snapshot().workers[0].stale, true);
  await monitor.configure(parseKryptexAccounts(''));
  assert.deepEqual(monitor.snapshot().workers, []);
});
