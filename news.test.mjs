import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMarketNews, readMarketNews } from './news.mjs';

const feed = { name: 'Decrypt', url: 'https://decrypt.co/feed', path: /^\/\d+\/[\w-]+\/?$/ };
const now = Date.now();
function story({ title = 'Bitcoin falls as ETF outflows resume', link = 'https://decrypt.co/12/bitcoin-etf?tracking=1',
  date = now, category = 'Markets', description = 'Funds reported outflows as traders watched Bitcoin &amp; Ethereum.' } = {}) {
  return `<item><title>${title}</title><link>${link}</link><description><![CDATA[${description}]]></description>
    <pubDate>${new Date(date).toUTCString()}</pubDate><category><![CDATA[${category}]]></category></item>`;
}
const rss = (...items) => '<rss><channel>' + items.join('') + '</channel></rss>';

test('uses recent market coverage with a clean summary and a direct publisher link', () => {
  const items = readMarketNews(rss(story(), story({ date: now - 4 * 86400000 }),
    story({ category: 'Sponsored' }), story({ link: 'https://example.com/12/bitcoin' }),
    story({ title: 'A new crypto game', description: 'The developers released an update.' })), feed, now);
  assert.equal(items.length, 1);
  assert.equal(items[0].url, 'https://decrypt.co/12/bitcoin-etf');
  assert.match(items[0].summary, /Bitcoin & Ethereum/);
});

test('keeps recent news available after both feeds fail', async () => {
  let available = true;
  const news = createMarketNews(async url => {
    if (!available || url.includes('crypto.news')) throw new Error('Unavailable');
    return new Response(rss(story()));
  });
  await news.refresh();
  assert.equal(news.snapshot().items.length, 1);
  available = false;
  await news.refresh();
  assert.equal(news.snapshot().unavailable, true);
  assert.equal(news.snapshot().items.length, 1);
});
