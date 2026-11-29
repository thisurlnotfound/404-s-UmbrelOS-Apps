import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFleet } from './miners.mjs';

const ip = '192.168.0.42';
const telemetry = {
  miner_name: 'Test miner',
  firmware_version: '0.2.101',
  hashrate_ghs: 1077.2,
  asic_temp_c: 59,
  accepted_shares: 32814,
  rejected_shares: 0,
  best_share_all_time: 13131928.8,
  best_share_session: 42,
  temperature_unit: 'F',
  pools: [{ slot: 1, active_endpoint: 'primary' }],
};

test('discovers HarloOS telemetry and resolves active primary and backup pools', async () => {
  const fleet = createFleet([ip], null, async url => {
    switch (new URL(url).pathname) {
      case '/api/telemetry':
        return telemetry;
      case '/api/pools':
        return { pools: [
          { slot: 1, host: 'primary.example', port: 3333, user: 'private-worker',
            active_endpoint: 'primary', connected: true },
          { slot: 2, host: 'inactive.example', active_endpoint: 'backup', connected: true,
            backup: { configured: true, host: 'backup.example', port: 4444 } },
          { slot: 3, host: 'offline.example', active_endpoint: 'offline', connected: false },
        ] };
      default:
        assert.fail('Unexpected endpoint ' + url);
    }
  });
  await fleet.discover();
  const [miner] = fleet.snapshot().miners;
  assert.equal(miner.name, 'Test miner');
  assert.equal(miner.firmware, 'HarloOS');
  assert.equal(miner.version, '0.2.101');
  assert.equal(miner.hashrate, 1.0772);
  assert.equal(miner.temperature, 59);
  assert.equal(miner.acceptedShares, 32814);
  assert.equal(miner.rejectedShares, 0);
  assert.equal(miner.bestShareAllTime, 13131928.8);
  assert.deepEqual(miner.pools, ['primary.example:3333', 'backup.example:4444']);
  assert.equal(miner.poolConnected, true);
  assert.doesNotMatch(JSON.stringify(miner), /private-worker/);
});

test('keeps HarloOS telemetry when the pool endpoint is unavailable', async () => {
  const fleet = createFleet([ip], null, async url => {
    if (url.endsWith('/api/telemetry')) return { ...telemetry, hashrate_ghs: 0 };
    throw new Error('HTTP 404');
  });
  await fleet.discover();
  const [miner] = fleet.snapshot().miners;
  assert.equal(miner.online, true);
  assert.equal(miner.hashrate, 0);
  assert.equal(miner.poolConnected, true);
  assert.deepEqual(miner.pools, []);
});

test('still discovers firmware exposing the legacy status endpoint', async () => {
  const fleet = createFleet([ip], null, async url => {
    if (url.endsWith('/api/system/info')) {
      return { hostname: 'Legacy', hashRate: 1200, temp: 50, ASICModel: 'BM1370' };
    }
    throw new Error('HTTP 404');
  });
  await fleet.discover();
  const [miner] = fleet.snapshot().miners;
  assert.equal(miner.name, 'Legacy');
  assert.equal(miner.acceptedShares, null);
  assert.equal(miner.rejectedShares, null);
  assert.equal(miner.bestShareAllTime, null);
});
