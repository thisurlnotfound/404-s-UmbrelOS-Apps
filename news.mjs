const feeds = [
  { name: 'Decrypt', url: 'https://decrypt.co/feed', path: /^\/\d+\/[\w-]+\/?$/ },
  { name: 'crypto.news', url: 'https://crypto.news/feed/', path: /^\/[\w-]+\/?$/ },
];
const marketDrivers = /\b(?:ETF[s]?|inflows?|outflows?|liquidations?|leverage|inflation|interest rates?|rate cuts?|Federal Reserve|Fed|tariffs?|market selloff|sell-off|rally|prices?|risk appetite|crypto markets?|volatility)\b/i;
const crypto = /\b(?:bitcoin|btc|crypto(?:currency|currencies)?|ethereum|ether|solana|altcoins?|digital assets?)\b/i;
const entities = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>', nbsp: ' ', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', ndash: '–', mdash: '—', hellip: '…' };

function plainText(value) {
  return value.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (entity, name) => {
      if (name[0] !== '#') return entities[name] ?? entity;
      const hex = name[1].toLowerCase() === 'x';
      const code = parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      return code <= 0x10ffff ? String.fromCodePoint(code) : '';
    })
    .replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function field(item, name) {
  return plainText(item.match(new RegExp('<' + name + '(?:\\s[^>]*)?>([\\s\\S]*?)</' + name + '>', 'i'))?.[1] ?? '');
}

export function readMarketNews(xml, feed, now = Date.now()) {
  const feedHost = new URL(feed.url).hostname;
  return [...xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)].flatMap(([, item]) => {
    const title = field(item, 'title');
    const description = field(item, 'description');
    const publishedAt = Date.parse(field(item, 'pubDate'));
    const text = title + ' ' + description;
    const categories = [...item.matchAll(/<category(?:\s[^>]*)?>([\s\S]*?)<\/category>/gi)]
      .map(([, category]) => plainText(category)).join(' ');
    if (!title || !description || !(publishedAt >= now - 72 * 3600000 && publishedAt <= now + 300000) ||
        !crypto.test(text) || !marketDrivers.test(text) ||
        /\b(?:sponsored|partner content|press release|subscriber.only|premium content)\b/i.test(title + ' ' + categories)) return [];
    let link;
    try { link = new URL(field(item, 'link')); } catch { return []; }
    if (link.protocol !== 'https:' || link.hostname !== feedHost || link.port ||
        link.username || link.password || !feed.path.test(link.pathname)) return [];
    link.search = '';
    link.hash = '';
    const firstSentence = description.match(/^.{35,240}?[.!?](?=\s|$)/)?.[0];
    const summary = firstSentence ?? (description.length > 240 ? description.slice(0, 240).replace(/\s+\S*$/, '') + '…' : description);
    return [{ title, summary, url: link.href, source: feed.name, publishedAt }];
  });
}

async function fetchFeed(feed, request) {
  const response = await request(feed.url, { signal: AbortSignal.timeout(8000), redirect: 'error' });
  if (!response.ok || !response.body) throw new Error('Feed unavailable');
  let size = 0;
  const chunks = [];
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 1024 * 1024) throw new Error('Feed too large');
    chunks.push(Buffer.from(chunk));
  }
  const xml = Buffer.concat(chunks).toString('utf8');
  if (!/<rss\b/i.test(xml)) throw new Error('Invalid RSS feed');
  return readMarketNews(xml, feed);
}

export function createMarketNews(request = fetch) {
  const cached = new Map();
  let updatedAt = null;
  let unavailable = false;
  return {
    async refresh() {
      const results = await Promise.allSettled(feeds.map(feed => fetchFeed(feed, request)));
      unavailable = results.every(result => result.status === 'rejected');
      for (const [index, result] of results.entries()) {
        if (result.status === 'fulfilled') cached.set(feeds[index].name, result.value);
      }
      if (!unavailable) updatedAt = Date.now();
    },
    snapshot() {
      const unique = new Map();
      const since = Date.now() - 72 * 3600000;
      const items = [...cached.values()].flat().filter(item => item.publishedAt >= since)
        .sort((a, b) => b.publishedAt - a.publishedAt);
      for (const item of items) {
        const key = item.title.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (!unique.has(key)) unique.set(key, item);
      }
      return { items: [...unique.values()].slice(0, 8), updatedAt, unavailable };
    },
  };
}
