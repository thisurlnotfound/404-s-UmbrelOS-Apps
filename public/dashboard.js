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
let pearlPoints = [];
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
  return { width, height, left: 65, right: width - 64, top: 10, bottom: height - 25 };
}

function chartRange() {
  const end = Math.max(points.at(-1)?.[0] ?? 0, pearlPoints.at(-1)?.[0] ?? 0);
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
  const series = [
    { readings: points, color: '#ffb558', symbol: 'BTC', axis: axisPrice, format: usd, pad: 1 },
    { readings: pearlPoints, color: '#79ddd0', symbol: 'PRL', axis: pearlUsd, format: pearlUsd, pad: .0001 },
  ];
  ctx.font = '12px system-ui';
  ctx.strokeStyle = '#383741';
  for (let i = 0; i < 4; i++) {
    const row = top + i * (bottom - top) / 3;
    ctx.beginPath();
    ctx.moveTo(left, row);
    ctx.lineTo(right, row);
    ctx.stroke();
  }
  if (points.length < 2 && pearlPoints.length < 2) {
    byId('point').textContent = '';
    return;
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
  series.forEach((coin, index) => {
    const readings = coin.readings.filter(([time]) => time >= start && time <= end);
    if (readings.length < 2) return;
    const prices = readings.map(([, price]) => price);
    const low = Math.min(...prices);
    const high = Math.max(...prices);
    const pad = Math.max((high - low) * .1, coin.pad);
    const min = Math.max(0, low - pad);
    const max = high + pad;
    const y = price => bottom - (price - min) / (max - min) * (bottom - top);
    ctx.fillStyle = coin.color;
    ctx.textAlign = index === 0 ? 'right' : 'left';
    for (let i = 0; i < 4; i++) {
      const price = max - i * (max - min) / 3;
      ctx.fillText(coin.axis.format(price), index === 0 ? left - 8 : right + 8, y(price) + 4);
    }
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
  if (!(points.length || pearlPoints.length) || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  const [start, end] = chartRange();
  const step = event.key === 'ArrowLeft' ? -3600 : 3600;
  selected = selected === null ? end : Math.max(start, Math.min(end, selected + step));
  drawChart();
});
canvas.addEventListener('blur', () => { selected = null; drawChart(); });
new ResizeObserver(drawChart).observe(byId('plot'));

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
    pearlPoints = market.pearl.prices;
    showQuote(market, 'price', 'market-status', 'Kraken', usd, 150000);
    showQuote(market.pearl, 'pearl-price', 'pearl-status', 'Kryptex', pearlUsd, 20 * 60000);
    const message = byId('chart-message');
    const missing = points.length < 2 && pearlPoints.length < 2;
    message.hidden = !missing;
    if (missing) message.textContent = 'Price history unavailable. Retrying…';
    const unavailable = [[points, market.historyAt, 'BTC'], [pearlPoints, market.pearl.historyAt, 'PRL']]
      .filter(([readings, time]) => readings.length < 2 || Date.now() - time > 15 * 60000)
      .map(([, , coin]) => coin);
    byId('chart-status').textContent = !missing && unavailable.length ? unavailable.join(' and ') + ' history may be incomplete or out of date.' : '';
    drawChart();
  } catch {
    for (const id of ['market-status', 'pearl-status']) byId(id).textContent = 'Could not refresh market data. Retrying…';
    if (!points.length && !pearlPoints.length) byId('chart-message').textContent = 'Price history unavailable. Retrying…';
  }
}
const kryptexAccounts = byId('kryptex-accounts');
const kryptexSave = byId('kryptex-save');
let kryptexSettingsDirty = false;
let kryptexSaving = false;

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
  if (!kryptexSettingsDirty && !kryptexSaving) kryptexAccounts.value = data.configuration;
  kryptexSave.disabled = kryptexSaving;
  const balance = byId('kryptex-balance');
  balance.hidden = !data.configuration;
  const { btc, usd: dollars, incomplete } = data.balance;
  const btcText = btc === null ? '— BTC' : btcBalance.format(btc) + ' BTC';
  const usdText = dollars === null ? '— USD' : usd.format(dollars) + ' USD';
  balance.textContent = data.loading && btc === null && dollars === null ? 'Balance loading…'
    : 'Balance ' + btcText + ' · ' + usdText + (incomplete ? ' (partial)' : '');
  byId('kryptex-status').textContent = !data.configuration ? 'Add a pool account to see its workers.'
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
  if (kryptexSaving) return;
  try {
    const data = await api('/api/kryptex');
    if (!kryptexSaving) renderKryptex(data);
  } catch {
    byId('kryptex-status').textContent = 'Could not load Kryptex workers. Retrying…';
  }
}
kryptexAccounts.addEventListener('input', () => { kryptexSettingsDirty = true; });
byId('kryptex-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (kryptexSaving) return;
  kryptexSaving = true;
  kryptexSave.disabled = true;
  kryptexAccounts.readOnly = true;
  const errorMessage = byId('kryptex-error');
  errorMessage.hidden = true;
  try {
    const data = await api('/api/kryptex', { method: 'POST',
      headers: { 'X-Mining-Monitor': 'kryptex', 'Content-Type': 'text/plain; charset=utf-8' },
      body: kryptexAccounts.value });
    kryptexSettingsDirty = false;
    kryptexSaving = false;
    renderKryptex(data);
  } catch (error) {
    errorMessage.textContent = error.message;
    errorMessage.hidden = false;
  } finally {
    kryptexSaving = false;
    kryptexSave.disabled = false;
    kryptexAccounts.readOnly = false;
  }
});

const walletAddress = byId('wallet-address');
const walletSave = byId('wallet-save');
let walletEditing = false;
let walletSaving = false;

function renderWallet(data) {
  if (!walletEditing) walletAddress.value = data.address;
  walletSave.disabled = walletSaving;
  const { address, balance, usd: dollars, pending, updatedAt, failed } = data;
  byId('wallet-values').hidden = !address;
  byId('wallet-btc').textContent = balance === null ? '— BTC' : btcBalance.format(balance) + ' BTC';
  byId('wallet-usd').textContent = dollars === null ? '— USD' : usd.format(dollars) + ' USD';
  const pendingText = pending !== null && pending !== 0
    ? ' · Includes ' + (pending > 0 ? '+' : '') + btcBalance.format(pending) + ' BTC pending' : '';
  byId('wallet-status').textContent = !address ? 'Add a Bitcoin address to track its balance.'
    : updatedAt ? (failed ? 'Last available reading ' : 'Updated ') + clock.format(updatedAt) + pendingText
      : failed ? 'Balance unavailable. Retrying…' : 'Fetching wallet balance…';
}

async function updateWallet() {
  if (walletSaving) return;
  try {
    const data = await api('/api/wallet');
    if (!walletSaving) renderWallet(data);
  } catch {
    byId('wallet-status').textContent = 'Could not load wallet balance. Retrying…';
  }
}

walletAddress.addEventListener('input', () => { walletEditing = true; });
byId('wallet-form').addEventListener('submit', async event => {
  event.preventDefault();
  if (walletSaving) return;
  walletSaving = true;
  walletSave.disabled = true;
  walletAddress.readOnly = true;
  const error = byId('wallet-error');
  error.hidden = true;
  try {
    const data = await api('/api/wallet', { method: 'POST',
      headers: { 'X-Mining-Monitor': 'wallet', 'Content-Type': 'text/plain; charset=utf-8' },
      body: walletAddress.value });
    walletEditing = false;
    renderWallet(data);
  } catch (failure) {
    error.textContent = failure.message;
    error.hidden = false;
  } finally {
    walletAddress.readOnly = false;
    walletSaving = false;
    walletSave.disabled = false;
  }
});

void updateWallet();
void updateFleet();
void updateKryptex();
void updateMarket();
setInterval(updateFleet, 3000);
setInterval(updateWallet, 5000);
setInterval(updateKryptex, 5000);
setInterval(updateMarket, 15000);
