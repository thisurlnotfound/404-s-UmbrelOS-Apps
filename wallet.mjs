import { readFile, rename, writeFile } from 'node:fs/promises';
import { readJson } from './miners.mjs';

const explorer = 'https://mempool.space/api/address/';

export function parseBitcoinAddress(input) {
  const address = input.trim();
  if (/^bc1[023456789acdefghjklmnpqrstuvwxyz]{11,87}$/i.test(address) &&
      (address === address.toLowerCase() || address === address.toUpperCase())) return address.toLowerCase();
  if (/^[13][1-9A-HJ-NP-Za-km-z]{25,34}$/.test(address) || address === '') return address;
  throw new Error('Enter a Bitcoin mainnet address.');
}

export function parseNebAddress(input) {
  const address = input.trim();
  if (address === '' || /^neb1[023456789acdefghjklmnpqrstuvwxyz]{11,86}$/.test(address)) return address;
  throw new Error('Enter a NEB address beginning with neb1.');
}

function netSatoshis(stats) {
  const funded = stats?.funded_txo_sum;
  const spent = stats?.spent_txo_sum;
  if (!Number.isSafeInteger(funded) || funded < 0 || !Number.isSafeInteger(spent) || spent < 0) {
    throw new Error('Invalid address balance response.');
  }
  return funded - spent;
}

function decodeBitcoin(data) {
  const confirmed = netSatoshis(data.chain_stats);
  return { units: confirmed + netSatoshis(data.mempool_stats), confirmed };
}

function decodeNeb(data) {
  const units = data.balance_units;
  if (!Number.isSafeInteger(units) || units < 0) throw new Error('Invalid NEB balance response.');
  return { units, confirmed: units };
}

export function openNebWallet(path, probe = readJson) {
  return openWallet(path, probe, {
    name: 'NEB',
    parseAddress: parseNebAddress,
    endpoint: 'https://neb.explorer.army/api/v1/address/',
    decode: decodeNeb,
  });
}

export async function openWallet(path, probe = readJson, {
  name = 'Bitcoin', parseAddress = parseBitcoinAddress, endpoint = explorer, decode = decodeBitcoin,
} = {}) {
  let address = '';
  if (path) {
    try {
      address = parseAddress(await readFile(path, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('Could not load ' + name + ' wallet settings:', error.message);
    }
  }
  let reading = null;
  let failed = false;
  let operation;
  let saving = false;

  async function read(target) {
    const data = await probe(endpoint + encodeURIComponent(target), 6000);
    if (data?.address !== target) throw new Error('Unexpected address response.');
    return { ...decode(data), updatedAt: Date.now() };
  }

  function refresh() {
    if (!address || saving || operation) return operation;
    const target = address;
    const active = read(target).then(result => {
      if (operation === active && address === target) {
        reading = result;
        failed = false;
      }
    }).catch(() => {
      if (operation === active && address === target) failed = true;
    }).finally(() => {
      if (operation === active) operation = null;
    });
    operation = active;
    return operation;
  }

  async function configure(next) {
    if (saving) return false;
    saving = true;
    try {
      let result = null;
      if (next) {
        try {
          result = await read(next);
        } catch (error) {
          if (['HTTP 400', 'HTTP 404'].includes(error.message)) throw new Error('The ' + name + ' address is invalid.');
          throw new Error('Could not verify the ' + name + ' address with the explorer. Try again.');
        }
      }
      if (path) {
        await writeFile(path + '.tmp', next, { mode: 0o600 });
        await rename(path + '.tmp', path);
      }
      address = next;
      reading = result;
      failed = false;
      operation = null;
      return true;
    } finally {
      saving = false;
    }
  }

  function snapshot(priceUsd = null) {
    const balance = reading ? reading.units / 1e8 : null;
    return {
      address, balance, usd: balance !== null && priceUsd > 0 ? balance * priceUsd : null,
      pending: reading ? (reading.units - reading.confirmed) / 1e8 : null,
      updatedAt: reading?.updatedAt ?? null, failed,
    };
  }

  return { configure, refresh, snapshot };
}
