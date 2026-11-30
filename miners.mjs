import { networkInterfaces } from 'node:os';
import { createConnection, isIPv4 } from 'node:net';
import { createHash } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';

const privateBlocks = [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16]];
const toInt = ip => ip.split('.').reduce((n, part) => n * 256 + Number(part), 0);
const toIp = n => [24, 16, 8, 0].map(shift => (n >>> shift) & 255).join('.');
const sizeOf = prefix => 2 ** (32 - prefix);

export function discoveryTargets(config, interfaces = networkInterfaces()) {
  const local = new Set();
  const automatic = [];
  for (const [name, addresses] of Object.entries(interfaces)) {
    for (const info of addresses) {
      if (!isIPv4(info.address) || info.internal) continue;
      local.add(info.address);
      if (!info.cidr || /^(docker|br-|veth|virbr|tailscale|wg|tun)/.test(name)) continue;
      const prefix = Math.max(24, Number(info.cidr.split('/')[1]));
      const start = Math.floor(toInt(info.address) / sizeOf(prefix)) * sizeOf(prefix);
      if (isPrivateRange(start, prefix)) automatic.push(toIp(start) + '/' + prefix);
    }
  }
  const entries = [...new Set(config ? config.split(',').map(s => s.trim()).filter(Boolean) : automatic)];
  const targets = new Set();
  for (const entry of entries) {
    const parts = entry.split('/');
    const [ip, bits = '32'] = parts;
    const prefix = Number(bits);
    if (parts.length > 2 || !isIPv4(ip) || !/^\d{1,2}$/.test(bits) || prefix < 22 || prefix > 32) {
      throw new Error('Use private IPv4 addresses or CIDRs from /22 through /32: ' + entry);
    }
    const size = sizeOf(prefix);
    const first = Math.floor(toInt(ip) / size) * size;
    if (!isPrivateRange(first, prefix)) throw new Error('Discovery requires a private IPv4 range: ' + entry);
    const offset = prefix < 31 ? 1 : 0;
    for (let i = offset; i < size - offset; i++) {
      const host = toIp(first + i);
      if (!local.has(host)) targets.add(host);
      if (targets.size > 2048) throw new Error('Configure at most 2,048 discovery targets.');
    }
  }
  return [...targets].sort((a, b) => toInt(a) - toInt(b));
}

function isPrivateRange(first, prefix) {
  return privateBlocks.some(([base, bits]) =>
    prefix >= bits && Math.floor(first / sizeOf(bits)) * sizeOf(bits) === toInt(base));
}

function value(...values) {
  return values.find(item => typeof item === 'string' && item.trim())?.trim().slice(0, 160) ?? null;
}

function number(...values) {
  for (const item of values) {
    if (typeof item !== 'number' && (typeof item !== 'string' || !item.trim())) continue;
    const parsed = Number(item);
    if (Number.isFinite(parsed)) return parsed;
  }
  return null;
}

function poolAddress(pool, port) {
  const address = typeof pool === 'string' ? pool : value(pool?.url, pool?.host, pool?.hostname, pool?.address);
  if (!address) return null;
  try {
    const url = new URL(address.includes('://') ? address : 'stratum+tcp://' + address);
    const poolPort = url.port || number(pool?.port, port);
    return url.hostname ? url.hostname + (poolPort ? ':' + poolPort : '') : null;
  } catch {
    return null;
  }
}

function harloPoolStatus(rows) {
  const configuredPool = rows.map(pool => poolAddress(pool)).find(Boolean) ?? null;
  const active = rows.filter(pool => pool?.connected !== false &&
    (pool?.active_endpoint === 'primary' || pool?.active_endpoint === 'backup'));
  const pools = active.map(pool =>
    poolAddress(pool.active_endpoint === 'backup' ? pool.backup : pool)).filter(Boolean);
  const poolConnected = active.length > 0 ? true
    : rows.some(pool => pool?.active_endpoint === 'offline' || pool?.connected === false) ? false : null;
  return { pools: [...new Set(pools)], configuredPool, poolConnected };
}

export function normalizeMiner(raw, ip) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const root = raw.data ?? raw;
  const stats = { ...root, ...(root.stats ?? root.telemetry ?? root.mining) };
  const system = { ...root, ...(root.system ?? root.device) };
  const model = value(system.model, system.deviceModel, system.board, system.ASICModel, system.asicModel);
  const firmware = value(system.firmware?.name, system.firmware, system.firmwareName, root.os, system.os);
  const harloTelemetry = typeof stats.miner_name === 'string' &&
    typeof stats.firmware_version === 'string' && number(stats.hashrate_ghs) !== null;
  const harlo = harloTelemetry || [firmware, system.version, system.hostname, root.firmwareVersion]
    .some(text => typeof text === 'string' && /harlo/i.test(text));
  const hashTh = number(stats.hashrateTHs, stats.hashrate_ths, stats.hashrate_th, stats.hashrateTH);
  const hashGh = number(stats.hashrateGhs, stats.hashrateGHs, stats.hashrate_ghs, stats.hashrate_gh,
    stats.hashRate, stats.hashrate);
  const hashrate = hashTh ?? (hashGh === null ? null : hashGh / 1000);
  const temperature = number(stats.asicTemp, stats.asic_temp, stats.asic_temp_c, stats.chipTemp,
    stats.temperature?.asic, stats.temperature, stats.temp, stats.tempC, stats.temp_c);
  const vrTemperature = number(stats.vr_temp_c, stats.vrTemp, stats.vrTempC);
  const acceptedShares = number(stats.accepted_shares, stats.sharesAccepted, stats.acceptedShares);
  const rejectedShares = number(stats.rejected_shares, stats.sharesRejected, stats.rejectedShares);
  const bestShareAllTime = number(stats.best_share_all_time, stats.bestShareAllTime);
  const poolList = [stats.pools, root.pools, stats.stratum?.pools].find(Array.isArray) ?? [];
  const pools = poolList.filter(pool => pool?.connected === true || pool?.active === true ||
    /^(connected|mining|active)$/i.test(pool?.state ?? pool?.status ?? ''))
    .map(pool => poolAddress(pool)).filter(Boolean);
  const usingFallback = stats.isUsingFallbackStratum === true || stats.isUsingFallbackStratum === 1;
  const configured = poolAddress(usingFallback ? stats.fallbackStratumURL : stats.stratumURL,
    usingFallback ? stats.fallbackStratumPort : stats.stratumPort);
  const connection = stats.poolConnected ?? stats.stratumConnected ?? stats.stratum?.connected;
  const connected = connection === true || connection === 1 ? true
    : connection === false || connection === 0 ? false : null;
  const active = poolAddress(stats.activePool ?? stats.connectedPool);
  if (connected !== false && active) pools.push(active);
  if (connected === true && pools.length === 0 && configured) pools.push(configured);
  if (hashrate === null || hashrate < 0 ||
      !(harlo || model || configured || pools.length || temperature !== null && acceptedShares !== null)) {
    return null;
  }
  return {
    ip,
    name: value(stats.miner_name, system.hostname, root.hostname, system.name, model) ?? ip,
    model,
    firmware: harlo ? 'HarloOS' : firmware,
    version: value(stats.firmware_version, system.version, system.firmwareVersion, root.version),
    hashrate,
    temperature,
    vrTemperature,
    acceptedShares: Number.isSafeInteger(acceptedShares) && acceptedShares >= 0 ? acceptedShares : null,
    rejectedShares: Number.isSafeInteger(rejectedShares) && rejectedShares >= 0 ? rejectedShares : null,
    bestShareAllTime: bestShareAllTime !== null && bestShareAllTime >= 0 ? bestShareAllTime : null,
    pools: [...new Set(pools)],
    configuredPool: configured ?? poolAddress(stats.pool ?? root.pool),
    poolConnected: connected,
    seenAt: Date.now(),
    online: true,
    ...(harloTelemetry && poolList.some(pool => typeof pool?.active_endpoint === 'string')
      ? harloPoolStatus(poolList) : {}),
  };
}

export async function readJson(url, timeout, maxBytes = 128 * 1024) {
  const response = await fetch(url, { signal: AbortSignal.timeout(timeout), redirect: 'error' });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('HTTP ' + response.status);
  }
  let size = 0;
  const parts = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Response too large');
    parts.push(Buffer.from(chunk));
  }
  return JSON.parse(Buffer.concat(parts).toString('utf8'));
}

function readAvalonCommand(ip, command, timeout) {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: ip, port: 4028 });
    const deadline = setTimeout(() => socket.destroy(new Error('Avalon API timed out')), timeout);
    let size = 0;
    const chunks = [];
    const finish = () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (error) {
        reject(error);
      }
      socket.destroy();
    };
    socket.once('connect', () => socket.write(JSON.stringify({ command })));
    socket.on('data', chunk => {
      const terminator = chunk.indexOf(0);
      const data = terminator === -1 ? chunk : chunk.subarray(0, terminator);
      size += data.length;
      if (size > 128 * 1024) {
        socket.destroy(new Error('Avalon API response too large'));
        return;
      }
      chunks.push(data);
      if (terminator !== -1) finish();
    });
    socket.once('end', finish);
    socket.once('error', reject);
    socket.once('close', () => clearTimeout(deadline));
  });
}

export async function readAvalon(ip, timeout, request = readAvalonCommand) {
  const version = (await request(ip, 'version', timeout)).VERSION?.[0];
  if (!version || !(/avalon|canaan/i.test(version.PROD ?? '') ||
      /^(?:avalon|nano\s*3s?$|mini\s*3$)/i.test(version.MODEL ?? ''))) return null;
  const optional = command => request(ip, command, timeout).catch(() => null);
  const [summaryReply, statsReply, poolsReply] = await Promise.all([
    request(ip, 'summary', timeout), optional('stats'), optional('pools'),
  ]);
  const summary = summaryReply.SUMMARY?.[0];
  const mhs = number(summary?.['MHS 5s'], summary?.['MHS av']);
  const ghs = number(summary?.['GHS 5s'], summary?.['GHS av']);
  const hashrate = mhs !== null ? mhs / 1e6 : ghs !== null ? ghs / 1e3 : null;
  if (hashrate === null || hashrate < 0) return null;

  const temperatures = [];
  const statsRows = Array.isArray(statsReply?.STATS) ? statsReply.STATS : [];
  for (const row of statsRows) {
    for (const [key, fields] of Object.entries(row ?? {})) {
      if (!/^MM ID\d+$/.test(key) || typeof fields !== 'string') continue;
      const max = number(fields.match(/\bTMax\[\s*(-?\d+(?:\.\d+)?)/)?.[1]);
      const average = number(fields.match(/\bTAvg\[\s*(-?\d+(?:\.\d+)?)/)?.[1]);
      if (max !== null && max > -273) temperatures.push(max);
      else if (average !== null && average > -273) temperatures.push(average);
    }
  }
  const poolRows = Array.isArray(poolsReply?.POOLS) ? poolsReply.POOLS : [];
  const activeRows = poolRows.filter(pool => String(pool?.['Stratum Active']).toLowerCase() === 'true');
  const pools = activeRows.map(pool => poolAddress(pool.URL)).filter(Boolean);
  const count = field => {
    const reading = number(summary?.[field]);
    return Number.isSafeInteger(reading) && reading >= 0 ? reading : null;
  };
  const model = value(version.MODEL, version.PROD);
  const best = number(summary['Best Share']);
  const identifier = [version.DNA, version.MAC].find(item => typeof item === 'string' && /[1-9a-f]/i.test(item));
  return {
    id: identifier ? createHash('sha256').update(identifier.toLowerCase()).digest('hex') : null,
    miner: {
      ip,
      name: model && !/avalon|canaan/i.test(model) ? 'Avalon ' + model : model ?? 'Avalon',
      model: null,
      firmware: 'Avalon',
      version: value(version.LVERSION, version.CGMiner),
      hashrate,
      temperature: temperatures.length ? Math.max(...temperatures) : null,
      vrTemperature: null,
      acceptedShares: count('Accepted'),
      rejectedShares: count('Rejected'),
      bestShareAllTime: best !== null && best >= 0 ? best : null,
      bestShareScope: 'Best observed',
      pools: [...new Set(pools)],
      configuredPool: poolRows.map(pool => poolAddress(pool?.URL)).find(Boolean) ?? null,
      poolConnected: poolRows.length ? activeRows.length > 0 : null,
      seenAt: Date.now(),
      online: true,
    },
  };
}

export async function openAvalonHistory(path) {
  const records = new Map();
  if (path) {
    try {
      for (const [id, reading] of Object.entries(JSON.parse(await readFile(path, 'utf8')))) {
        if (/^[a-f0-9]{64}$/.test(id) && Number.isFinite(reading) && reading >= 0) records.set(id, reading);
      }
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('Could not load Avalon best-share history:', error.message);
    }
  }
  let writing = Promise.resolve();
  return (id, reading) => {
    if (!id) return reading;
    const previous = records.get(id) ?? null;
    if (reading === null || previous !== null && reading <= previous) return previous;
    records.set(id, reading);
    if (path) {
      writing = writing.then(async () => {
        await writeFile(path + '.tmp', JSON.stringify(Object.fromEntries(records)), { mode: 0o600 });
        await rename(path + '.tmp', path);
      }).catch(error => console.warn('Could not save Avalon best-share history:', error.message));
    }
    return reading;
  };
}

export function createFleet(targets, statusPath, probe = readJson,
  { avalon = readAvalon, recordAvalonBest = (_id, reading) => reading } = {}) {
  const miners = new Map();
  const paths = [...new Set([statusPath, '/api/telemetry', '/api/system/info',
    '/api/v1/status', '/api/v1/system/info'].filter(Boolean))];
  let operation;
  let scanning = false;
  let lastScan = null;

  async function collect(ip, timeout) {
    const known = miners.get(ip);
    async function collectAvalon() {
      try {
        const result = await avalon(ip, timeout);
        if (!result) return false;
        result.miner.bestShareAllTime = recordAvalonBest(result.id, result.miner.bestShareAllTime);
        miners.set(ip, { path: null, miner: result.miner });
        return true;
      } catch {
        return false;
      }
    }
    if (known?.path === null && await collectAvalon()) return;
    const candidates = known?.path ? [...new Set([known.path, ...paths])] : paths;
    for (const path of candidates) {
      try {
        const miner = normalizeMiner(await probe('http://' + ip + path, timeout), ip);
        if (miner) {
          let deviceId;
          if (miner.firmware === 'HarloOS') {
            const [updates, pools] = await Promise.allSettled([
              probe('http://' + ip + '/api/updates', timeout),
              path === '/api/telemetry' ? probe('http://' + ip + '/api/pools', timeout) : null,
            ]);
            deviceId = value(updates.value?.device_id, known?.deviceId);
            if (deviceId) miner.name = deviceId;
            if (Array.isArray(pools.value?.pools)) {
              Object.assign(miner, harloPoolStatus(pools.value.pools));
            }
          }
          miners.set(ip, { path, miner, deviceId });
          return;
        }
      } catch (error) {
        const code = error.cause?.code;
        if (error.name === 'TimeoutError' || code === 'ECONNREFUSED' || code === 'EHOSTUNREACH') break;
      }
    }
    if (known?.path !== null && await collectAvalon()) return;
    if (known) known.miner.online = false;
  }

  function run(discover) {
    if (operation) return operation;
    scanning = discover;
    const hosts = discover ? targets : [...miners.keys()];
    let next = 0;
    operation = Promise.all(Array.from({ length: Math.min(hosts.length, 24) }, async () => {
      while (next < hosts.length) await collect(hosts[next++], discover ? 1000 : 2500);
    })).finally(() => {
      if (discover) lastScan = Date.now();
      scanning = false;
      operation = null;
    });
    return operation;
  }

  return {
    async discover() {
      if (operation && !scanning) await operation;
      return run(true);
    },
    refresh: () => run(false),
    snapshot: () => ({
      scanning, lastScan, targetCount: targets.length,
      miners: [...miners.values()].map(({ miner }) => miner)
        .sort((a, b) => Number(b.online) - Number(a.online) || toInt(a.ip) - toInt(b.ip)),
    }),
  };
}
