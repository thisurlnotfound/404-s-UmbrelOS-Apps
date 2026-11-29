const byId = id => document.getElementById(id);
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const shareCount = new Intl.NumberFormat();
const dailyRevenue = new Intl.NumberFormat(undefined, { maximumSignificantDigits: 4 });
const shortHashrate = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const axisPrice = new Intl.NumberFormat('en-US', {
  style: 'currency', currency: 'USD', maximumFractionDigits: 0,
});
const clock = new Intl.DateTimeFormat(undefined, { timeStyle: 'short' });
const date = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const canvas = byId('chart');
const scan = byId('scan');
let points = [];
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

function formatBestShare(value) {
  if (value >= 1e12) return (value / 1e12).toFixed(2) + 'T';
  if (value >= 1e9) return (value / 1e9).toFixed(2) + 'G';
  if (value >= 1e6) return (value / 1e6).toFixed(2) + 'M';
  return formatShares(value);
}

function minerRow(miner) {
  const row = document.createElement('tr');
  const identity = cell('', [miner.ip, miner.model !== miner.name && miner.model, miner.firmware, miner.version]
    .filter(Boolean).join(' · '));
  const link = document.createElement('a');
  link.href = 'http://' + miner.ip + '/';
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.textContent = miner.name;
  identity.prepend(link);
  const rate = miner.hashrate < 1 && miner.hashrate > 0
    ? (miner.hashrate * 1000).toFixed(0) + ' GH/s' : miner.hashrate.toFixed(2) + ' TH/s';
  const temperature = miner.temperature === null ? '—' : miner.temperature.toFixed(1) + ' °C';
  const pool = miner.pools.length
    ? cell(miner.pools.join(', '), miner.online ? 'Connected' : 'Last connected')
    : miner.online && miner.poolConnected === true ? cell('—', 'Connected · host unavailable')
      : cell(miner.configuredPool ?? '—', miner.online && miner.poolConnected === false ? 'Disconnected'
        : miner.configuredPool ? 'Configured' : null);
  const status = cell(miner.online ? 'Online' : 'Offline',
    miner.online ? null : 'Last seen ' + dateTime.format(miner.seenAt));
  status.className = miner.online ? 'online' : 'offline';
  pool.className = 'pool';
  row.append(identity, cell(rate), cell(temperature), cell(formatShares(miner.acceptedShares)),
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
            old.lastChild.textContent = td.lastChild.textContent;
          } else old.replaceWith(td);
        }
      } else current.replaceWith(row);
    }
    while (body.children.length > fleet.miners.length) body.lastElementChild.remove();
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
  return { width, height, left: 65, right: width - 10, top: 10, bottom: height - 25 };
}

function drawChart() {
  if (points.length < 2) return;
  const { width, height, left, right, top, bottom } = chartLayout();
  if (right <= left || bottom <= top) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  const first = points[0][0];
  const last = points.at(-1)[0];
  const start = Math.min(first, last - 72 * 3600);
  const prices = points.map(point => point[1]);
  const min = Math.min(...prices);
  const max = Math.max(...prices);
  const pad = Math.max((max - min) * .1, 1);
  const x = timestamp => left + (timestamp - start) / (last - start) * (right - left);
  const y = price => bottom - (price - min + pad) / (max - min + 2 * pad) * (bottom - top);
  ctx.font = '12px system-ui';
  ctx.fillStyle = '#aeabb4';
  ctx.strokeStyle = '#383741';
  ctx.textAlign = 'right';
  for (let i = 0; i < 4; i++) {
    const row = top + i * (bottom - top) / 3;
    ctx.beginPath();
    ctx.moveTo(left, row);
    ctx.lineTo(right, row);
    ctx.stroke();
    ctx.fillText(axisPrice.format(max + pad - i * (max - min + 2 * pad) / 3), left - 8, row + 4);
  }
  for (let i = 0; i < 4; i++) {
    const t = start + (last - start) * i / 3;
    ctx.textAlign = i === 0 ? 'left' : i === 3 ? 'right' : 'center';
    ctx.fillText(date.format(t * 1000), x(t), height - 5);
  }
  const line = new Path2D();
  points.forEach(([t, p], i) => i ? line.lineTo(x(t), y(p)) : line.moveTo(x(t), y(p)));
  const fill = new Path2D(line);
  fill.lineTo(x(last), bottom);
  fill.lineTo(x(first), bottom);
  fill.closePath();
  const gradient = ctx.createLinearGradient(0, top, 0, bottom);
  gradient.addColorStop(0, '#ffb55852');
  gradient.addColorStop(1, '#ffb55800');
  ctx.fillStyle = gradient;
  ctx.fill(fill);
  ctx.strokeStyle = '#ffb558';
  ctx.lineWidth = 2;
  ctx.stroke(line);
  if (selected !== null && points[selected]) {
    const [t, p] = points[selected];
    ctx.fillStyle = '#ffb558';
    ctx.beginPath();
    ctx.arc(x(t), y(p), 4, 0, Math.PI * 2);
    ctx.fill();
    byId('point').textContent = dateTime.format(t * 1000) + ' · ' + usd.format(p);
  } else byId('point').textContent = '';
}

canvas.addEventListener('pointermove', event => {
  if (points.length < 2) return;
  const { left, right } = chartLayout();
  const last = points.at(-1)[0];
  const start = Math.min(points[0][0], last - 72 * 3600);
  const t = start + (event.offsetX - left) / (right - left) * (last - start);
  selected = points.reduce((best, point, i) =>
    Math.abs(point[0] - t) < Math.abs(points[best][0] - t) ? i : best, 0);
  drawChart();
});
canvas.addEventListener('pointerleave', () => { selected = null; drawChart(); });
canvas.addEventListener('keydown', event => {
  if (!points.length || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
  event.preventDefault();
  selected = Math.max(0, Math.min(points.length - 1, (selected ?? points.length) + (event.key === 'ArrowLeft' ? -1 : 1)));
  drawChart();
});
canvas.addEventListener('blur', () => { selected = null; drawChart(); });
new ResizeObserver(drawChart).observe(byId('plot'));

async function updateMarket() {
  try {
    const market = await api('/api/market');
    const message = byId('chart-message');
    points = market.prices;
    message.hidden = points.length >= 2;
    if (!message.hidden) message.textContent = 'Price history unavailable. Retrying…';
    if (market.price !== null) byId('price').textContent = usd.format(market.price);
    const stale = Date.now() - market.quoteAt > 150000;
    byId('market-status').textContent = market.quoteAt
      ? 'Kraken · ' + (stale ? 'Last available quote ' : 'Updated ') + clock.format(market.quoteAt)
      : 'Kraken quote unavailable. Retrying…';
    if (market.historyAt && Date.now() - market.historyAt > 15 * 60000) {
      message.hidden = false;
      message.textContent = 'History may be out of date.';
    }
    drawChart();
  } catch {
    byId('market-status').textContent = 'Could not refresh market data. Retrying…';
    if (!points.length) byId('chart-message').textContent = 'Price history unavailable. Retrying…';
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

function renderKryptex(data) {
  if (!kryptexSettingsDirty && !kryptexSaving) kryptexAccounts.value = data.configuration;
  kryptexSave.disabled = kryptexSaving;
  byId('kryptex-status').textContent = !data.configuration ? 'Add a pool account to see its workers.'
    : data.failed ? data.failed + ' pool account(s) unavailable. Retrying…'
      : data.loading && !data.workers.length ? 'Fetching Kryptex workers…'
        : data.workers.length ? data.workers.length + (data.workers.length === 1 ? ' worker' : ' workers')
          : 'Kryptex returned no active workers for these accounts.';
  const rows = data.workers.map(worker => {
    const row = document.createElement('tr');
    const details = [worker.coin, worker.scheme, worker.stale ? 'Last available reading' : null].filter(Boolean);
    row.append(cell(worker.worker, details.join(' · ')), cell(formatPoolHashrate(worker.hashrate)),
      cell(worker.estimate === null ? '—' : dailyRevenue.format(worker.estimate) + ' ' + worker.coin),
      cell(formatShares(worker.accepted)), cell(formatShares(worker.rejected)));
    return row;
  });
  byId('kryptex-workers').replaceChildren(...rows);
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

void updateFleet();
void updateKryptex();
void updateMarket();
setInterval(updateFleet, 3000);
setInterval(updateKryptex, 5000);
setInterval(updateMarket, 15000);
