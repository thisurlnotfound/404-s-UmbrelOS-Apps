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

function netSatoshis(stats) {
  const funded = stats?.funded_txo_sum;
  const spent = stats?.spent_txo_sum;
  if (!Number.isSafeInteger(funded) || funded < 0 || !Number.isSafeInteger(spent) || spent < 0) {
    throw new Error('Invalid address balance response.');
  }
  return funded - spent;
}

export async function openWallet(path, probe = readJson) {
  let address = '';
  if (path) {
    try {
      address = parseBitcoinAddress(await readFile(path, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') console.warn('Could not load Bitcoin wallet settings:', error.message);
    }
  }
  let reading = null;
  let failed = false;
  let operation;
  let saving = false;

  async function read(target) {
    const data = await probe(explorer + encodeURIComponent(target), 6000);
    if (data?.address !== target) throw new Error('Unexpected address response.');
    const confirmed = netSatoshis(data.chain_stats);
    return { satoshis: confirmed + netSatoshis(data.mempool_stats), confirmed, updatedAt: Date.now() };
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
          if (error.message === 'HTTP 400') throw new Error('The Bitcoin address is invalid.');
          throw new Error('Could not verify the address with mempool.space. Try again.');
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

  function snapshot(btcUsd = null) {
    const balance = reading ? reading.satoshis / 1e8 : null;
    return {
      address, balance, usd: balance !== null && btcUsd > 0 ? balance * btcUsd : null,
      pending: reading ? (reading.satoshis - reading.confirmed) / 1e8 : null,
      updatedAt: reading?.updatedAt ?? null, failed,
    };
  }

  return { configure, refresh, snapshot };
}
