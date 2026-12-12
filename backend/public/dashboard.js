const byId = (id) => document.getElementById(id);
const number = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 1 });
const clock = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'short', timeStyle: 'medium' });
const value = (reading, unit) => reading == null ? '—' : `${number.format(reading)} ${unit}`;
let host;
const alertVersions = new Map();
let evidenceRequest = 0;
let readingHistory = false;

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
  const readings = [
    ['Sağlık skoru', value(health?.score, '/ 100')],
    ['CPU kullanımı', value(snapshot?.cpuUsagePct, '%')],
    ['CPU sıcaklığı', value(snapshot?.cpuTempC, '°C')],
    ['GPU sıcaklığı', value(snapshot?.gpuTempC, '°C')],
    ['RAM kullanımı', value(snapshot?.ramUsagePct, '%')],
  ];
  byId('metrics').replaceChildren(...readings.map(([label, reading]) => {
    const card = element('div', '', 'metric');
    card.append(element('span', label), element('strong', reading));
    return card;
  }));
  byId('device').textContent = snapshot ? `${snapshot.host} · ${clock.format(new Date(snapshot.timestampIso))}` : 'Ölçüm bekleniyor';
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
  if (!alerts.length) list.append(element('p', emptyMessage));
}

async function refreshHistory() {
  if (readingHistory) return;
  readingHistory = true;
  const windowType = byId('window').value;
  try {
    const history = await read(`telemetry/summaries?window=${windowType}&limit=10` + deviceQuery());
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

byId('window').addEventListener('change', refreshHistory);
byId('assistant').addEventListener('submit', (event) => { event.preventDefault(); ask(false); });
byId('report').addEventListener('click', () => ask(true));
refresh();
refreshHistory();
setInterval(refreshHistory, 30_000);
