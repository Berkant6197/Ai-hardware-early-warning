const byId = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 1 });
const clock = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'medium' });
const shortClock = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' });
const value = (reading, unit) => reading == null ? '—' : `${number.format(reading)} ${unit}`;
let host;
const alertVersions = new Map();
let evidenceRequest = 0;
let readingHistory = false;
let view = 'genel';
let chartMode = 'temperature';
let chartSamples = [];
let chartRequest = 0;

async function read(path, body) {
  const response = await fetch('/api/' + path, body ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  } : { cache: 'no-store' });
  if (!response.ok) throw new Error('Sunucu isteği tamamlayamadı.');
  return response.json();
}

function deviceQuery() {
  return host ? '&host=' + encodeURIComponent(host) : '';
}

function element(tag, label, className) {
  const node = document.createElement(tag);
  node.textContent = label;
  if (className) node.className = className;
  return node;
}

function row(values) {
  const tr = document.createElement('tr');
  tr.append(...values.map((entry) => element('td', entry)));
  return tr;
}

function showMetrics(snapshot, health) {
  const current = snapshot?.dataStatus === 'CURRENT';
  const states = { HEALTHY: 'Sistem dengeli', DEGRADED: 'Kontrol öneriliyor',
    CRITICAL: 'Kritik uyarı var', STALE: 'Ölçüm güncel değil', NO_DATA: 'Ölçüm bekleniyor' };
  const workloads = { IDLE: 'Boşta', ACTIVE: 'Aktif kullanım', UNDER_LOAD: 'Yük altında', TRANSITION: 'Yük geçişi' };
  const score = current ? health?.score : null;
  byId('health-status').textContent = !snapshot ? states.NO_DATA : !current ? states.STALE :
    (states[health?.status] ?? 'Sağlık durumu hesaplanıyor');
  const alertCount = health?.activeAlertCount;
  byId('health-context').textContent = current
    ? [workloads[snapshot.workloadState], alertCount == null ? '' : `${alertCount} aktif donanım uyarısı`].filter(Boolean).join(' · ')
    : 'Güncel sağlık durumu için yeni ölçüm bekleniyor.';
  byId('score').textContent = score == null ? '—' : number.format(score);
  byId('score-ring').style.setProperty('--progress', `${score == null ? 0 : Math.max(0, Math.min(100, score))}%`);
  byId('score-ring').style.setProperty('--ring-color',
    health?.status === 'CRITICAL' ? 'var(--danger)' : health?.status === 'DEGRADED' ? 'var(--warning)' : 'var(--accent)');

  const readings = [
    ['CPU sıcaklığı', value(snapshot?.cpuTempC, '°C'), `İşlemci yükü ${value(snapshot?.cpuUsagePct, '%')}`, snapshot?.cpuUsagePct],
    ['GPU sıcaklığı', value(snapshot?.gpuTempC, '°C'), `Grafik yükü ${value(snapshot?.gpuLoadPct, '%')}`, snapshot?.gpuLoadPct],
    ['RAM kullanımı', value(snapshot?.ramUsagePct, '%'), `${value(snapshot?.ramUsedGb, 'GB')} / ${value(snapshot?.ramTotalGb, 'GB')}`, snapshot?.ramUsagePct],
    ['Disk doluluğu', value(snapshot?.diskMaxUsagePct, '%'), `Yazma ${value(snapshot?.diskWriteMbS, 'MB/sn')}`, snapshot?.diskMaxUsagePct],
  ];
  byId('metrics').replaceChildren(...readings.map(([label, reading, detail, progress]) => {
    const card = element('div', '', 'metric');
    card.append(element('span', label), element('strong', reading), element('small', detail));
    if (Number.isFinite(progress)) {
      const meter = element('div', '', 'meter');
      const fill = element('i', '');
      fill.style.width = `${Math.max(0, Math.min(100, progress))}%`;
      meter.append(fill);
      meter.setAttribute('aria-hidden', 'true');
      card.append(meter);
    }
    return card;
  }));
  byId('device').textContent = snapshot?.host ?? 'Ölçüm bekleniyor';
  byId('gpu-name').textContent = snapshot?.gpuName ?? '';
  byId('sample-time').textContent = snapshot ? `Son ölçüm ${shortClock.format(new Date(snapshot.timestampIso))}` : '';
  byId('connection').textContent = current ? 'Canlı ölçüm' : snapshot ? 'Son ölçüm eski' : 'Ölçüm yok';
  byId('connection').dataset.current = current;
}

async function showEvidence(alert) {
  const request = ++evidenceRequest;
  const dialog = byId('alert-details');
  const output = byId('evidence');
  byId('evidence-title').textContent = alert.title;
  output.textContent = 'Ölçümler yükleniyor…';
  if (!dialog.open) dialog.showModal();
  try {
    const evidence = await read(`telemetry/alert-context/${alert.id}`);
    if (request !== evidenceRequest) return;
    if (alert.component === 'RAM') {
      showMemoryEvidence(output, evidence.memory);
      return;
    }
    const cpu = evidence.samples.map((sample) => sample.cpuTempC).filter((temp) => temp != null);
    output.textContent = evidence.samples.length
      ? `${clock.format(new Date(evidence.fromIso))} – ${clock.format(new Date(evidence.toIso))} · ${evidence.samples.length} ölçüm · CPU en sıcak ${value(cpu.length ? Math.max(...cpu) : null, '°C')}`
      : 'Bu uyarının ölçüm kayıtları yok.';
  } catch (error) {
    if (request === evidenceRequest) output.textContent = error.message;
  }
}

function showMemoryEvidence(output, memory) {
  output.replaceChildren();
  if (!memory) {
    output.append(element('p', 'Uyarı anına ait RAM ölçümü bulunamadı.'));
    return;
  }
  output.append(element('p', `${clock.format(new Date(memory.timestampIso))} · RAM kullanımı ${value(memory.usagePct, '%')} · ${value(memory.usedGb, 'GB')} / ${value(memory.totalGb, 'GB')}`));
  if (!memory.processes.length) {
    output.append(element('p', 'Bu ölçümde uygulama kullanımı kaydedilmemiş.'));
    return;
  }
  const table = document.createElement('table');
  table.createCaption().textContent = 'En çok bellek kullanan kayıtlı uygulamalar';
  const heading = table.createTHead().insertRow();
  heading.append(...['Uygulama', 'Toplam RAM payı', 'Yaklaşık kullanım'].map((label) => {
    const cell = element('th', label);
    cell.scope = 'col';
    return cell;
  }));
  table.createTBody().append(...memory.processes.map((process) => row([
    `${process.name} (${process.pid})`, value(process.memoryPct, '%'), value(process.estimatedGb, 'GB'),
  ])));
  const wrapper = element('div', '', 'scroll');
  wrapper.append(table);
  output.append(wrapper);
}

function showAlerts(id, alerts, emptyMessage) {
  const version = alerts.map((alert) => alert.id).join(',');
  if (version === alertVersions.get(id)) return;
  alertVersions.set(id, version);
  const list = byId(id);
  list.replaceChildren(...alerts.map((alert) => {
    const item = element('div', '', 'alert');
    item.dataset.severity = alert.severity;
    const testAlert = alert.category === 'TEST_NOTIFICATION';
    const heading = alert.severity === 'CRITICAL' ? 'Kritik' : 'Uyarı';
    const details = element('button', alert.component === 'RAM' ? 'RAM ayrıntısı' : 'Olay ölçümleri');
    details.type = 'button';
    details.addEventListener('click', () => showEvidence(alert));
    item.append(element('strong', testAlert ? alert.title : `${heading} · ${alert.title}`),
      element('p', clock.format(new Date(alert.detectedAtIso)) + ' · ' + alert.description));
    if (!testAlert) item.append(details);
    return item;
  }));
  if (!alerts.length) {
    const empty = element('p', '', 'empty');
    const icon = element('span', '✓');
    icon.setAttribute('aria-hidden', 'true');
    empty.append(icon, document.createTextNode(emptyMessage));
    list.append(empty);
  }
}

function drawChart() {
  const canvas = byId('trend');
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!width || !height) return;
  const scale = window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);

  const temperature = chartMode === 'temperature';
  const unit = temperature ? '°C' : '%';
  const keys = temperature ? ['cpuTempC', 'gpuTempC'] : ['cpuUsagePct', 'ramUsagePct'];
  const names = temperature ? ['CPU', 'GPU'] : ['CPU', 'RAM'];
  byId('legend-a').textContent = names[0];
  byId('legend-b').textContent = names[1];
  const readings = keys.map((key) => chartSamples.map((entry) => entry[key]).filter(Number.isFinite));
  const valid = readings.flat();
  const message = byId('chart-message');
  message.hidden = valid.length > 0;
  if (!valid.length) return;

  const last = chartSamples.at(-1).timestampMs;
  const first = last - Number(byId('trend-range').value) * 60_000;
  const low = temperature ? Math.floor(Math.min(...valid) / 10) * 10 - 10 : 0;
  const high = temperature ? Math.max(low + 20, Math.ceil(Math.max(...valid) / 10) * 10 + 5) : 100;
  const frame = { left: 46, top: 12, width: width - 61, height: height - 40 };
  if (frame.width <= 0) return;
  const x = (stamp) => frame.left + (stamp - first) / (last - first) * frame.width;
  const y = (reading) => frame.top + (high - reading) / (high - low) * frame.height;
  ctx.font = '11px Segoe UI, sans-serif';
  ctx.fillStyle = '#a7b1b9';
  ctx.strokeStyle = '#353e45';
  for (let i = 0; i <= 4; i++) {
    const level = low + (high - low) * i / 4;
    ctx.beginPath();
    ctx.moveTo(frame.left, y(level));
    ctx.lineTo(frame.left + frame.width, y(level));
    ctx.stroke();
    ctx.textAlign = 'right';
    ctx.fillText(Math.round(level) + unit, frame.left - 8, y(level) + 3);
  }
  for (let i = 0; i <= 4; i++) {
    const stamp = first + (last - first) * i / 4;
    ctx.textAlign = i === 0 ? 'left' : i === 4 ? 'right' : 'center';
    ctx.fillText(shortClock.format(stamp), x(stamp), height - 5);
  }
  ctx.save();
  ctx.beginPath();
  ctx.rect(frame.left - 2, frame.top - 2, frame.width + 4, frame.height + 4);
  ctx.clip();
  keys.forEach((key, index) => {
    const color = ['#cef875', '#7eb6ff'][index];
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.8;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let previous;
    for (const sample of chartSamples) {
      if (!Number.isFinite(sample[key])) { previous = undefined; continue; }
      const point = [x(sample.timestampMs), y(sample[key])];
      if (!previous || sample.timestampMs - previous > 10_000) ctx.moveTo(...point);
      else ctx.lineTo(...point);
      previous = sample.timestampMs;
    }
    ctx.stroke();
    const latest = chartSamples.findLast((sample) => Number.isFinite(sample[key]));
    if (latest) {
      ctx.beginPath();
      ctx.arc(x(latest.timestampMs), y(latest[key]), 3, 0, 2 * Math.PI);
      ctx.fillStyle = color;
      ctx.fill();
    }
  });
  ctx.restore();
  canvas.setAttribute('aria-label', keys.map((_, index) =>
    readings[index].length ? `${names[index]} ${value(Math.min(...readings[index]), unit)} ile ${value(Math.max(...readings[index]), unit)} arası`
      : `${names[index]} ölçümü yok`).join('. '));
}

async function refreshChart() {
  if (view !== 'genel') return;
  const request = ++chartRequest;
  const minutes = Number(byId('trend-range').value);
  byId('chart-caption').textContent = minutes === 60 ? 'Son bir saatteki ölçümler' : `Son ${minutes} dakikadaki ölçümler`;
  try {
    const rows = await read(`telemetry/history?minutes=${minutes}&limit=2000` + deviceQuery());
    if (chartRequest !== request) return;
    chartSamples = rows;
    byId('chart-message').textContent = 'Bu aralıkta grafik ölçümü yok.';
  } catch (error) {
    if (chartRequest !== request) return;
    chartSamples = [];
    byId('chart-message').textContent = error.message;
  }
  drawChart();
}

async function refreshHistory() {
  if (readingHistory) return;
  readingHistory = true;
  const windowType = byId('window').value;
  try {
    const history = await read(`telemetry/summaries?window=${windowType}&limit=30` + deviceQuery());
    if (windowType !== byId('window').value) return;
    const rows = history.map((summary) => row([
      clock.format(new Date(summary.windowEndIso)), value(summary.cpuAvg, '%'),
      value(summary.cpuTempMax, '°C'), value(summary.gpuTempMax, '°C'), number.format(summary.sampleCount),
    ]));
    byId('history').replaceChildren(...(rows.length ? rows : [row(['Özet bekleniyor', '—', '—', '—', '—'])]));
  } catch (error) {
    byId('history').replaceChildren(row([error.message, '—', '—', '—', '—']));
  } finally {
    readingHistory = false;
    if (windowType !== byId('window').value) refreshHistory();
  }
}

async function refresh() {
  try {
    const snapshot = await read('telemetry/latest');
    host = snapshot?.host;
    const [health, alerts] = await Promise.all([
      read('analysis/health-score?minutes=15' + deviceQuery()),
      read('analysis/alerts/groups?' + new URLSearchParams(host ? { host } : {})),
    ]);
    showMetrics(snapshot, health);
    showAlerts('active-alerts', alerts.active, 'Aktif uyarı yok.');
    showAlerts('past-alerts', alerts.history, 'Geçmiş uyarı yok.');
    showAlerts('overview-alerts', alerts.active.slice(0, 3), 'Aktif uyarı yok.');
    byId('nav-count').hidden = !alerts.active.length;
    byId('nav-count').textContent = alerts.active.length;
  } catch {
    showMetrics(null, null);
    byId('connection').textContent = 'Bağlantı kesildi';
  } finally {
    setTimeout(refresh, 5_000);
  }
}

async function ask(report) {
  const question = byId('question').value.trim();
  const output = byId('answer');
  const source = byId('answer-source');
  source.hidden = true;
  output.hidden = false;
  if (!report && question.length < 2) {
    output.textContent = 'Bir soru yaz.';
    return;
  }
  const buttons = byId('assistant').querySelectorAll('button');
  for (const button of buttons) button.disabled = true;
  output.textContent = 'Yanıt hazırlanıyor…';
  try {
    const body = { host, period: byId('weekly').checked ? '7d' : undefined };
    if (!report) body.question = question;
    const result = await read(report ? 'assistant/report' : 'assistant/chat', body);
    const providers = { 'rag-local': 'Yerel asistan', gemini: 'Gemini', openai: 'OpenAI' };
    source.textContent = providers[result.provider] ?? 'Sağlık asistanı';
    source.hidden = false;
    output.textContent = report
      ? [result.summaryTitle, result.executiveSummary,
        ...result.recommendations.map((item) => item.action)].filter(Boolean).join('\n\n')
      : result.answer;
  } catch (error) {
    output.textContent = error.message;
  } finally {
    for (const button of buttons) button.disabled = false;
  }
}

function navigate(focusHeading = false) {
  const key = location.hash.slice(1);
  view = ['genel', 'gecmis', 'uyarilar', 'asistan'].includes(key) ? key : 'genel';
  document.querySelectorAll('[data-screen]').forEach((screen) => { screen.hidden = screen.dataset.screen !== view; });
  document.querySelectorAll('nav [data-view]').forEach((link) => {
    if (link.dataset.view === view) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  if (focusHeading) {
    byId('view-' + view).querySelector('h1').focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
  if (view === 'gecmis') refreshHistory();
  if (view === 'genel') refreshChart();
}

byId('trend-range').addEventListener('change', refreshChart);
byId('chart-modes').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-chart]');
  if (!button) return;
  chartMode = button.dataset.chart;
  [...byId('chart-modes').children].forEach((child) => child.setAttribute('aria-pressed', child === button));
  drawChart();
});
new ResizeObserver(drawChart).observe(byId('trend'));
window.addEventListener('hashchange', () => navigate(true));
byId('window').addEventListener('change', refreshHistory);
byId('assistant').addEventListener('submit', (event) => { event.preventDefault(); ask(false); });
byId('report').addEventListener('click', () => ask(true));
navigate();
refresh();
setInterval(() => {
  if (view === 'gecmis') refreshHistory();
  if (view === 'genel') refreshChart();
}, 15_000);
