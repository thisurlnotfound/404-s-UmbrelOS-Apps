import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createFleet, openAvalonHistory, readAvalon } from './miners.mjs';

const ip = '192.168.0.42';
const telemetry = {
  miner_name: 'Test miner',
  firmware_version: '0.2.101',
  hashrate_ghs: 1077.2,
  asic_temp_c: 59,
  vr_temp_c: 65.8,
  accepted_shares: 32814,
  rejected_shares: 0,
  best_share_all_time: 13131928.8,
  best_share_session: 42,
  temperature_unit: 'F',
  pools: [{ slot: 1, active_endpoint: 'primary' }],
};

test('uses the HarloOS telemetry name and resolves active pools without querying updates', async () => {
  let minerName = telemetry.miner_name;
  const paths = [];
  const fleet = createFleet([ip], null, async url => {
    const path = new URL(url).pathname;
    paths.push(path);
    switch (path) {
      case '/api/telemetry':
        return { ...telemetry, miner_name: minerName };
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
  assert.equal(miner.vrTemperature, 65.8);
  assert.equal(miner.acceptedShares, 32814);
  assert.equal(miner.rejectedShares, 0);
  assert.equal(miner.bestShareAllTime, 13131928.8);
  assert.deepEqual(miner.pools, ['primary.example:3333', 'backup.example:4444']);
  assert.equal(miner.poolConnected, true);
  assert.doesNotMatch(JSON.stringify(miner), /private-worker/);
  minerName = 'Renamed miner';
  await fleet.refresh();
  assert.equal(fleet.snapshot().miners[0].name, 'Renamed miner');
  assert.deepEqual(paths, ['/api/telemetry', '/api/pools', '/api/telemetry', '/api/pools']);
});

test('keeps the HarloOS telemetry name and readings when optional endpoints are unavailable', async () => {
  const fleet = createFleet([ip], null, async url => {
    if (url.endsWith('/api/telemetry')) return { ...telemetry, hashrate_ghs: 0 };
    throw new Error('HTTP 404');
  });
  await fleet.discover();
  const [miner] = fleet.snapshot().miners;
  assert.equal(miner.name, 'Test miner');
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

test('discovers Avalon and HarloOS in one fleet and keeps the Avalon best share after a reset', async () => {
  const avalonIp = '192.168.0.43';
  let bestShare = 336979731;
  const recordAvalonBest = await openAvalonHistory();
  const fleet = createFleet([ip, avalonIp], null, async url => {
    if (url === 'http://' + ip + '/api/telemetry') return telemetry;
    throw new Error('HTTP 404');
  }, {
    recordAvalonBest,
    avalon: (address, timeout) => readAvalon(address, timeout, async (_address, command) => {
      switch (command) {
        case 'version':
          return { VERSION: [{ MODEL: 'Nano3s', DNA: 'AB1234', CGMiner: '4.11.1' }] };
        case 'summary':
          return { SUMMARY: [{ 'MHS 5s': 5755948.93, Accepted: 40808, Rejected: 0, 'Best Share': bestShare }] };
        case 'stats':
          return { STATS: [{ 'MM ID0': 'Temp[69] TMax[93] TAvg[90]' }] };
        case 'pools':
          return { POOLS: [
            { URL: 'stratum+tcp://worker:private@primary.example:3333', 'Stratum Active': true },
            { URL: 'stratum+tcp://inactive.example:3333', 'Stratum Active': false },
          ] };
        default:
          assert.fail('Unexpected command ' + command);
      }
    }),
  });
  await fleet.discover();
  const [harlo, avalon] = fleet.snapshot().miners;
  assert.equal(harlo.firmware, 'HarloOS');
  assert.equal(avalon.name, 'Avalon Nano3s');
  assert.equal(avalon.hashrate.toFixed(4), '5.7559');
  assert.equal(avalon.temperature, 93);
  assert.equal(avalon.vrTemperature, null);
  assert.equal(avalon.acceptedShares, 40808);
  assert.equal(avalon.rejectedShares, 0);
  assert.equal(avalon.bestShareAllTime, bestShare);
  assert.deepEqual(avalon.pools, ['primary.example:3333']);
  assert.doesNotMatch(JSON.stringify(avalon), /private|AB1234/);
  bestShare = 25;
  await fleet.refresh();
  assert.equal(fleet.snapshot().miners[1].bestShareAllTime, 336979731);
});

test('does not identify an unrelated cgminer device as an Avalon', async () => {
  const miner = await readAvalon(ip, 1000, async (_address, command) => {
    assert.equal(command, 'version');
    return { VERSION: [{ MODEL: 'Other' }] };
  });
  assert.equal(miner, null);
});
