import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openWallet, parseBitcoinAddress } from './wallet.mjs';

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
