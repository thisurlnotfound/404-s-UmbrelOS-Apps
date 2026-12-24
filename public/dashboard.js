const byId = id => document.getElementById(id);
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const shareCount = new Intl.NumberFormat();
const btcBalance = new Intl.NumberFormat(undefined, { maximumFractionDigits: 8 });
const shortHashrate = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const pearlUsd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 4 });
const axisPrice = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 0,
});
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const canvas = byId('chart');
const scan = byId('scan');
let points = [];
let bchPoints = [];
let pearlPoints = [];
let nebPoints = [];
let historyTimes = {};
const chartCoins = [...byId('chart-coins').querySelectorAll('input')];
const selectedCoins = () => new Set(chartCoins.filter(input => input.checked).map(input => input.value));
try {
  const saved = JSON.parse(localStorage.getItem('mining-monitor-chart-coins'));
  if (Array.isArray(saved)) chartCoins.forEach(input => { input.checked = saved.includes(input.value); });
} catch {}
let selected = null;
let submitting = false;
let scanning = true;
let targetCount = 0;

async function api(path, options) {
  const response = await fetch(path, { ...options, signal: AbortSignal.timeout(8000) });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? 'Request failed.');
  return body;
}

function updateScanButton() {
  scan.disabled = scanning || submitting || !targetCount;
  scan.textContent = scanning || submitting ? 'Scanning…' : 'Scan network';
}

function cell(text, detail) {
  const td = document.createElement('td');
  td.textContent = text;
  if (detail) {
    const small = document.createElement('small');
    small.textContent = detail;
    td.append(small);
  }
  return td;
}

function formatShares(value) {
  return value == null ? '—' : shareCount.format(value);
}

function sumMetric(rows, field) {
  let total = null;
  for (const row of rows) {
    if (Number.isFinite(row[field])) total = (total ?? 0) + row[field];
  }
  return total;
}

function totalsRow(...cells) {
  const row = document.createElement('tr');
  const label = document.createElement('th');
  label.scope = 'row';
  label.textContent = 'Total';
  row.append(label, ...cells);
  return row;
}

function formatMinerHashrate(hashrate) {
  if (hashrate === null) return '—';
  return hashrate < 1 && hashrate > 0
    ? (hashrate * 1000).toFixed(0) + ' GH/s' : hashrate.toFixed(2) + ' TH/s';
}

function minerTotals(miners) {
  return totalsRow(cell(formatMinerHashrate(sumMetric(miners, 'hashrate'))), cell(''), cell(''),
    cell(formatShares(sumMetric(miners, 'acceptedShares'))),
    cell(formatShares(sumMetric(miners, 'rejectedShares'))), cell(''), cell(''), cell(''));
}

function formatBestShare(value) {
  if (value >= 1e12) return (value / 1e12).toFixed(2) + 'T';
  if (value >= 1e9) return (value / 1e9).toFixed(2) + 'G';
  if (value >= 1e6) return (value / 1e6).toFixed(2) + 'M';
  return formatShares(value);
}

function minerRow(miner) {
  const row = document.createElement('tr');
  const identity = cell('', [miner.model !== miner.name && miner.model, miner.firmware, miner.version]
    .filter(Boolean).join(' · '));
  const link = document.createElement('a');
  link.href = 'http://' + miner.ip + '/';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = miner.name && miner.name !== miner.ip ? miner.name : 'Unnamed miner';
  identity.prepend(link);
  const rate = formatMinerHashrate(miner.hashrate);
  const formatTemperature = value => value == null ? '—' : value.toFixed(1) + ' °C';
  const pool = miner.pools.length
    ? cell(miner.pools.join(', '), miner.online ? 'Connected' : 'Last connected')
    : miner.online && miner.poolConnected === true ? cell('—', 'Connected · host unavailable')
      : cell(miner.configuredPool ?? '—', miner.online && miner.poolConnected === false ? 'Disconnected'
        : miner.configuredPool ? 'Configured' : null);
  const status = cell(miner.online ? 'Online' : 'Offline',
    miner.online ? null : 'Last seen ' + dateTime.format(miner.seenAt));
  status.className = miner.online ? 'online' : 'offline';
  pool.className = 'pool';
  row.append(identity, cell(rate), cell(formatTemperature(miner.temperature)),
    cell(formatTemperature(miner.vrTemperature)), cell(formatShares(miner.acceptedShares)),
    cell(formatShares(miner.rejectedShares)),
    cell(formatBestShare(miner.bestShareAllTime), miner.bestShareAllTime === null ? null : miner.bestShareScope),
    pool, status);
  return row;
}

async function updateFleet() {
  try {
    const fleet = await api('/api/fleet');
    scanning = fleet.scanning;
    targetCount = fleet.targetCount;
    updateScanButton();
    const online = fleet.miners.filter(miner => miner.online).length;
    byId('fleet-status').textContent = scanning ? 'Checking ' + targetCount + ' addresses…'
      : online + ' online · ' + (fleet.miners.length - online) + ' offline' +
        (fleet.lastScan && targetCount ? ' · Last scan ' + clock.format(fleet.lastScan) : '');
    // Keep focused links intact when the device identity and position haven't changed.
    const body = byId('miners');
    for (const [index, miner] of fleet.miners.entries()) {
      const row = minerRow(miner);
      const current = body.children[index];
      if (!current) body.append(row);
      else if (current.firstChild.firstChild.href === row.firstChild.firstChild.href) {
        for (const [i, td] of [...row.children].entries()) {
          const old = current.children[i];
          if (old.textContent === td.textContent && old.className === td.className) continue;
          if (i === 0) {
            old.firstChild.textContent = td.firstChild.textContent;
            old.children[1]?.remove();
            if (td.children[1]) old.append(td.children[1]);
          } else old.replaceWith(td);
        }
      } else current.replaceWith(row);
    }
    while (body.children.length > fleet.miners.length) body.lastElementChild.remove();
    byId('miner-totals').replaceChildren(minerTotals(fleet.miners));
    byId('miner-table').hidden = fleet.miners.length === 0;
    const empty = byId('empty');
    empty.hidden = fleet.miners.length > 0;
    empty.textContent = !targetCount ? 'No local IPv4 subnet detected. Set MINER_SUBNETS in the app configuration.'
      : scanning ? 'Looking for miners on your network…'
        : 'No compatible miners found. Check that the miners are powered on and reachable from your Umbrel.';
  } catch {
    byId('fleet-status').textContent = 'Could not load miner status. Retrying…';
  }
}

scan.addEventListener('click', async () => {
  submitting = true;
  updateScanButton();
  byId('scan-error').hidden = true;
  try {
    await api('/api/scan', { method: 'POST', headers: { 'X-Mining-Monitor': 'scan' } });
    await updateFleet();
  } catch (error) {
    byId('scan-error').textContent = error.message;
    byId('scan-error').hidden = false;
  } finally {
    submitting = false;
    updateScanButton();
  }
});

function chartLayout() {
  const { width, height } = canvas.getBoundingClientRect();
  return { width, height, left: 65, right: width - 64, top: 17, bottom: height - 32 };
}

function chartRange() {
  const end = Math.max(bchPoints.at(-1)?.[0] ?? 0, points.at(-1)?.[0] ?? 0, pearlPoints.at(-1)?.[0] ?? 0, nebPoints.at(-1)?.[0] ?? 0);
  return [end - 72 * 3600, end];
}

function drawChart() {
  const { width, height, left, right, top, bottom } = chartLayout();
  if (right <= left || bottom <= top) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const [start, end] = chartRange();
  const x = time => left + (time - start) / (end - start) * (right - left);
  const enabled = selectedCoins();
  const series = [
    { readings: points, color: '#ffb558', symbol: 'BTC', axis: axisPrice, format: usd, pad: 1 },
    { readings: bchPoints, color: '#87caff', symbol: 'BCH', axis: usd, format: usd, pad: .01 },
    { readings: pearlPoints, color: '#79ddd0', symbol: 'PRL', axis: pearlUsd, format: pearlUsd, pad: .0001 },
    { readings: nebPoints, color: '#c6a4ff', symbol: 'NEB', axis: pearlUsd, format: pearlUsd, pad: .0001 },
  ].map(coin => ({ ...coin, readings: enabled.has(coin.symbol)
    ? coin.readings.filter(([time]) => time >= start && time <= end) : [] }));
  const missing = series.every(coin => coin.readings.length < 2);
  const message = byId('chart-message');
  message.hidden = !missing;
  message.textContent = enabled.size ? 'Price history unavailable. Retrying…' : 'Select a coin to show its price history.';
  const unavailable = series.filter(coin => enabled.has(coin.symbol) &&
    (coin.readings.length < 2 || Date.now() - historyTimes[coin.symbol] > 15 * 60000));
  byId('chart-status').textContent = !missing && unavailable.length
    ? unavailable.map(coin => coin.symbol).join(' and ') + ' history may be incomplete or out of date.' : '';
  if (missing) {
    byId('point').textContent = '';
    return;
  }
  ctx.font = '12px system-ui';
  ctx.strokeStyle = '#383741';
  for (let i = 0; i < 4; i++) {
    const row = top + i * (bottom - top) / 3;
    ctx.beginPath();
    ctx.moveTo(left, row);
    ctx.lineTo(right, row);
    ctx.stroke();
  }
  ctx.fillStyle = '#aeabb4';
  for (let i = 0; i < 4; i++) {
    const t = start + (end - start) * i / 3;
    ctx.textAlign = i === 0 ? 'left' : i === 3 ? 'right' : 'center';
    ctx.fillText(date.format(t * 1000), x(t), height - 5);
  }
  const selectedTime = selected !== null && selected >= start && selected <= end ? selected : null;
  if (selectedTime !== null) {
    ctx.strokeStyle = '#625e6b';
    ctx.beginPath();
    ctx.moveTo(x(selectedTime), top);
    ctx.lineTo(x(selectedTime), bottom);
    ctx.stroke();
  }
  const labels = [];
  const secondaryPrices = series.slice(2).filter(coin => coin.readings.length >= 2)
    .flatMap(coin => coin.readings.map(([, price]) => price));
  const rightAxis = series.findIndex((coin, index) => index >= 2 && coin.readings.length >= 2);
  series.forEach((coin, index) => {
    const { readings } = coin;
    if (readings.length < 2) return;
    const leftAxis = index < 2;
    const paired = leftAxis && series[1 - index].readings.length >= 2;
    const prices = leftAxis ? readings.map(([, price]) => price) : secondaryPrices;
    const low = Math.min(...prices);
    const high = Math.max(...prices);
    const pad = Math.max((high - low) * .1, coin.pad);
    const min = Math.max(0, low - pad);
    const max = high + pad;
    const y = price => bottom - (price - min) / (max - min) * (bottom - top);
    ctx.fillStyle = coin.color;
    ctx.textAlign = leftAxis ? 'right' : 'left';
    if (leftAxis || index === rightAxis) {
      if (!leftAxis) ctx.fillStyle = '#aeabb4';
      for (let i = 0; i < 4; i++) {
        const price = max - i * (max - min) / 3;
        ctx.fillText(coin.axis.format(price), leftAxis ? left - 8 : right + 8, y(price) + 4 + (paired ? (index ? 7 : -7) : 0));
      }
    }
    ctx.fillStyle = coin.color;
    ctx.strokeStyle = coin.color;
    ctx.lineWidth = 2;
    ctx.beginPath();
    readings.forEach(([t, p], i) => {
      if (i && t - readings[i - 1][0] <= 2 * 3600) ctx.lineTo(x(t), y(p));
      else ctx.moveTo(x(t), y(p));
    });
    ctx.stroke();
    if (selectedTime === null) return;
    const [t, p] = readings.reduce((current, point) =>
      Math.abs(point[0] - selectedTime) < Math.abs(current[0] - selectedTime) ? point : current);
    if (Math.abs(t - selectedTime) > 3600) return;
    ctx.beginPath();
    ctx.arc(x(t), y(p), 4, 0, Math.PI * 2);
    ctx.fill();
    labels.push(coin.symbol + ' ' + coin.format.format(p));
  });
  byId('point').textContent = labels.length ? [dateTime.format(selectedTime * 1000), ...labels].join(' · ') : '';
}

canvas.addEventListener('pointermove', event => {
  const { left, right } = chartLayout();
  if (right <= left) return;
  const [start, end] = chartRange();
  const progress = Math.max(0, Math.min(1, (event.offsetX - left) / (right - left)));
  selected = Math.max(start, Math.min(end, Math.round((start + progress * (end - start)) / 3600) * 3600));
  drawChart();
});
canvas.addEventListener('pointerleave', () => { selected = null; drawChart(); });
canvas.addEventListener('keydown', event => {
  if (!(points.length || bchPoints.length || pearlPoints.length || nebPoints.length) || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  const [start, end] = chartRange();
  const step = event.key === 'ArrowLeft' ? -3600 : 3600;
  selected = selected === null ? end : Math.max(start, Math.min(end, selected + step));
  drawChart();
});
canvas.addEventListener('blur', () => { selected = null; drawChart(); });
new ResizeObserver(drawChart).observe(byId('plot'));
byId('chart-coins').addEventListener('change', () => {
  try { localStorage.setItem('mining-monitor-chart-coins', JSON.stringify([...selectedCoins()])); } catch {}
  drawChart();
});

function showQuote(data, priceId, statusId, source, format, maxAge) {
  if (data.price !== null) byId(priceId).textContent = format.format(data.price);
  const stale = Date.now() - data.quoteAt > maxAge;
  byId(statusId).textContent = data.quoteAt
    ? source + ' · ' + (stale ? 'Last available quote ' : 'Updated ') + clock.format(data.quoteAt)
    : source + ' quote unavailable. Retrying…';
}

async function updateMarket() {
  try {
    const market = await api('/api/market');
    points = market.prices;
    bchPoints = market.bch.prices;
    pearlPoints = market.pearl.prices;
    nebPoints = market.neb.prices;
    historyTimes = { BTC: market.historyAt, BCH: market.bch.historyAt, PRL: market.pearl.historyAt, NEB: market.neb.historyAt };
    showQuote(market, 'price', 'market-status', 'Kraken', usd, 150000);
    showQuote(market.bch, 'bch-price', 'bch-status', 'Kraken', usd, 150000);
    showQuote(market.pearl, 'pearl-price', 'pearl-status', 'Kryptex', pearlUsd, 20 * 60000);
    showQuote(market.neb, 'neb-price', 'neb-status', 'CoinGecko', pearlUsd, 20 * 60000);
    drawChart();
  } catch {
    for (const id of ['market-status', 'bch-status', 'pearl-status', 'neb-status']) byId(id).textContent = 'Could not refresh market data. Retrying…';
    drawChart();
  }
}
function formatPoolHashrate(hashrate) {
  if (hashrate === null) return '—';
  const units = ['H/s', 'kH/s', 'MH/s', 'GH/s', 'TH/s', 'PH/s', 'EH/s'];
  let unit = 0;
  while (hashrate >= 1000 && unit < units.length - 1) {
    hashrate /= 1000;
    unit++;
  }
  return shortHashrate.format(hashrate) + ' ' + units[unit];
}

function formatRevenue(value) {
  return value === null ? '—' : usd.format(value);
}

function kryptexTotals(workers) {
  const byCoin = new Map();
  for (const worker of workers) {
    if (!byCoin.has(worker.coin)) byCoin.set(worker.coin, []);
    byCoin.get(worker.coin).push(worker);
  }
  const rates = [...byCoin].map(([coin, rows]) => {
    const rate = formatPoolHashrate(sumMetric(rows, 'hashrate'));
    return byCoin.size > 1 ? coin + ' ' + rate : rate;
  });
  const hashrate = cell(rates[0] ?? '—');
  for (const rate of rates.slice(1)) {
    hashrate.append(document.createElement('br'), document.createTextNode(rate));
  }
  return totalsRow(hashrate, cell(formatRevenue(sumMetric(workers, 'monthlyRevenueUsd'))),
    cell(formatShares(sumMetric(workers, 'accepted'))), cell(formatShares(sumMetric(workers, 'rejected'))));
}

function renderKryptex(data) {
  const balance = byId('kryptex-balance');
  balance.hidden = !data.configuration;
  const { btc, usd: dollars, incomplete } = data.balance;
  const btcText = btc === null ? '— BTC' : btcBalance.format(btc) + ' BTC';
  const usdText = dollars === null ? '— USD' : usd.format(dollars) + ' USD';
  balance.textContent = data.loading && btc === null && dollars === null ? 'Balance loading…'
    : 'Balance ' + btcText + ' · ' + usdText + (incomplete ? ' (partial)' : '');
  byId('kryptex-status').textContent = !data.configuration ? 'Add a pool account in Settings to see its workers.'
    : data.failed ? data.failed + ' pool account(s) unavailable. Retrying…'
      : data.loading && !data.workers.length ? 'Fetching Kryptex workers…'
        : data.workers.length ? data.workers.length + (data.workers.length === 1 ? ' worker' : ' workers')
          : 'Kryptex returned no active workers for these accounts.';
  const rows = data.workers.map(worker => {
    const row = document.createElement('tr');
    const details = [worker.coin, worker.scheme, worker.stale ? 'Last available reading' : null].filter(Boolean);
    row.append(cell(worker.worker, details.join(' · ')), cell(formatPoolHashrate(worker.hashrate)),
      cell(formatRevenue(worker.monthlyRevenueUsd)),
      cell(formatShares(worker.accepted)), cell(formatShares(worker.rejected)));
    return row;
  });
  byId('kryptex-workers').replaceChildren(...rows);
  byId('kryptex-totals').replaceChildren(kryptexTotals(data.workers));
  byId('kryptex-table').hidden = rows.length === 0;
  byId('kryptex-note').hidden = rows.length === 0;
}

async function updateKryptex() {
  try {
    const data = await api('/api/kryptex');
    renderKryptex(data);
  } catch {
    byId('kryptex-status').textContent = 'Could not load Kryptex workers. Retrying…';
  }
}
function renderWallet(data, id, symbol, name) {
  const { address, balance, usd: dollars, pending, updatedAt, failed } = data;
  byId(id + '-values').hidden = !address;
  byId(id + '-amount').textContent = (balance === null ? '—' : btcBalance.format(balance)) + ' ' + symbol;
  byId(id + '-usd').textContent = dollars === null ? '— USD' : usd.format(dollars) + ' USD';
  const pendingText = pending !== null && pending !== 0
    ? ' · Includes ' + (pending > 0 ? '+' : '') + btcBalance.format(pending) + ' BTC pending' : '';
  byId(id + '-status').textContent = !address ? 'Add a ' + name + ' address in Settings to track its balance.'
    : updatedAt ? (failed ? 'Last available reading ' : 'Updated ') + clock.format(updatedAt) + pendingText
      : failed ? 'Balance unavailable. Retrying…' : 'Fetching wallet balance…';
}

async function updateWallet(id, symbol, name) {
  try {
    const data = await api('/api/' + id);
    renderWallet(data, id, symbol, name);
  } catch {
    byId(id + '-status').textContent = 'Could not load wallet balance. Retrying…';
  }
}

function updateWallets() {
  void updateWallet('wallet', 'BTC', 'Bitcoin');
  void updateWallet('neb-wallet', 'NEB', 'NEB');
}

const newsPanel = byId('market-news');
const newsPause = byId('news-pause');
const newsPageSize = 3;
const newsSlots = Array.from({ length: newsPageSize }, () => {
  const article = byId('news-story').content.firstElementChild.cloneNode(true);
  byId('news-articles').append(article);
  return article;
});
let newsItems = [];
let newsPage = 0;
let newsPaused = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

function showNewsPage() {
  const start = Math.min(newsPage * newsPageSize, Math.max(0, newsItems.length - newsPageSize));
  for (const [offset, article] of newsSlots.entries()) {
    const item = newsItems[start + offset];
    article.hidden = !item;
    if (!item) continue;
    const link = article.querySelector('a');
    link.href = item.url;
    link.textContent = item.title;
    article.querySelector('.news-summary').textContent = item.summary;
    article.querySelector('.news-source').textContent = item.source + ' · ' + dateTime.format(item.publishedAt);
  }
  byId('news-controls').hidden = newsItems.length <= newsPageSize;
  byId('news-count').textContent = (start + 1) + '–' + Math.min(start + newsPageSize, newsItems.length) + ' / ' + newsItems.length;
  newsPause.textContent = newsPaused ? 'Play' : 'Pause';
}

function stepNews(direction) {
  const pages = Math.ceil(newsItems.length / newsPageSize);
  if (pages < 2) return;
  newsPage = (newsPage + direction + pages) % pages;
  showNewsPage();
}

async function updateNews() {
  const status = byId('news-status');
  try {
    const news = await api('/api/news');
    newsItems = news.items;
    newsPage = Math.min(newsPage, Math.max(0, Math.ceil(newsItems.length / newsPageSize) - 1));
    status.textContent = news.unavailable ? (newsItems.length ? 'Showing the last available headlines.' : 'News feeds unavailable. Retrying…')
      : !news.updatedAt ? 'Loading market headlines…'
        : newsItems.length ? '' : 'No recent market headlines from the news feeds.';
    status.hidden = !status.textContent;
    showNewsPage();
  } catch {
    status.textContent = newsItems.length ? 'Showing the last available headlines.' : 'Could not load headlines. Retrying…';
    status.hidden = false;
  }
}

byId('news-prev').addEventListener('click', () => stepNews(-1));
byId('news-next').addEventListener('click', () => stepNews(1));
newsPause.addEventListener('click', () => {
  newsPaused = !newsPaused;
  showNewsPage();
});
setInterval(() => {
  if (!newsPaused && !document.hidden && !newsPanel.matches(':hover, :focus-within')) stepNews(1);
}, 12000);

void updateNews();
setInterval(updateNews, 60000);
updateWallets();
void updateFleet();
void updateKryptex();
void updateMarket();
setInterval(updateFleet, 3000);
setInterval(updateWallets, 5000);
setInterval(updateKryptex, 5000);
setInterval(updateMarket, 15000);
