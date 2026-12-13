import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openNebWallet, openWallet, parseBitcoinAddress, parseNebAddress } from './wallet.mjs';

test('tracks NEB on-chain units and converts them to USD', async () => {
  const address = parseNebAddress('neb1' + 'q'.repeat(58));
  assert.throws(() => parseNebAddress('bc1qbitcoin'));
  const wallet = await openNebWallet(null, async url => {
    assert.equal(url, 'https://neb.explorer.army/api/v1/address/' + address);
    return { address, balance_units: 250000000, immature_units: 50000000 };
  });
  await wallet.configure(address);
  const result = wallet.snapshot(0.32);
  assert.equal(result.balance, 2.5);
  assert.equal(result.usd, 0.8);
  assert.equal(result.pending, 0);
});

test('accepts a mainnet address and blocks URLs and mixed-case Bech32', () => {
  assert.equal(parseBitcoinAddress(' 1111111111111111111114oLvT2 '), '1111111111111111111114oLvT2');
  assert.throws(() => parseBitcoinAddress('https://mempool.space'));
  assert.throws(() => parseBitcoinAddress('bc1Qqqqqqqqqqqq'));
});

test('calculates balance including pending spends and keeps the last reading on failure', async () => {
  const address = '1111111111111111111114oLvT2';
  let unavailable = false;
  const wallet = await openWallet(null, async url => {
    assert.equal(url, 'https://mempool.space/api/address/' + address);
    if (unavailable) throw new Error('Explorer unavailable');
    return { address, chain_stats: { funded_txo_sum: 1250000, spent_txo_sum: 250000 },
      mempool_stats: { funded_txo_sum: 100000, spent_txo_sum: 300000 } };
  });
  await wallet.configure(address);
  const quote = wallet.snapshot(50000);
  assert.equal(quote.balance, 0.008);
  assert.equal(quote.pending, -0.002);
  assert.equal(quote.usd, 400);
  unavailable = true;
  await wallet.refresh();
  assert.equal(wallet.snapshot().failed, true);
  assert.equal(wallet.snapshot().balance, 0.008);
  await wallet.configure('');
  assert.equal(wallet.snapshot().balance, null);
});
