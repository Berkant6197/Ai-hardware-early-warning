import { explainAlert, incidentMetricLabel, incidentReading } from './studio-alert-copy.js';
import { processApplicationName } from './studio-process-names.js';

const date = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'medium', timeStyle: 'short' });
const time = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' });
const number = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 2 });
const risks = {
  LOW: ['Düşük risk', 'good'], MEDIUM: ['Orta risk', 'warning'], HIGH: ['Yüksek risk', 'critical'],
  CRITICAL: ['Kritik risk', 'critical'], UNKNOWN: ['Risk belirlenemedi', 'neutral'],
};
const components = { CPU: 'İşlemci', GPU: 'Ekran kartı', RAM: 'Bellek', DISK: 'Disk', SYSTEM: 'Sistem' };
const severities = { CRITICAL: ['Kritik', 'critical'], WARNING: ['Uyarı', 'warning'], INFO: ['Bilgi', 'info'] };
const methods = { gemini: 'Gemini', openai: 'OpenAI', 'rag-local': 'Yerel analiz' };
const workloads = {
  IDLE: 'Boşta', ACTIVE: 'Aktif kullanım', UNDER_LOAD: 'Yük altında', TRANSITION: 'Yük geçişi',
  INSUFFICIENT_DATA: 'Yük durumu kaydedilmedi',
};

function el(tag, cls, content) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (content != null) node.textContent = content;
  return node;
}

function button(label, action, style = 'button') {
  const node = el('button', style, label);
  node.type = 'button';
  node.onclick = action;
  return node;
}

function pill(label, tone) {
  const node = el('span', 'status-pill', label);
  node.dataset.tone = tone || 'neutral';
  return node;
}

function formatted(formatter, raw) {
  const instant = new Date(raw ?? Number.NaN);
  return Number.isFinite(+instant) ? formatter.format(instant) : '—';
}

function reading(raw, suffix = '') {
  return Number.isFinite(raw) ? number.format(raw) + suffix : '—';
}

function title(label, description, eyebrow) {
  const head = el('header', 'page-heading diagnostic-heading');
  const copy = el('div');
  if (eyebrow) copy.append(el('span', 'eyebrow', eyebrow));
  copy.append(el('h1', '', label), el('p', 'muted', description));
  head.append(copy);
  return head;
}

function makeSelect(label, options) {
  const select = el('select');
  select.setAttribute('aria-label', label);
  for (const [value, text] of options) {
    const option = el('option', '', text);
    option.value = value;
    select.append(option);
  }
  return select;
}

function timeOf(alert) { return Number(alert.detectedAtMs ?? Date.parse(alert.detectedAtIso)); }
function isTest(alert) { return alert.category === 'TEST_NOTIFICATION'; }

function describeSeverity(alert) {
  return isTest(alert) ? ['Test bildirimi', 'neutral'] : (severities[alert.severity] || ['Kayıt', 'neutral']);
}

function lineChart(samples, metric, label, eventTime) {
  const numeric = samples.filter((sample) => Number.isFinite(incidentReading(sample, metric)));
  if (numeric.length < 2) return null;
  const first = Date.parse(samples[0].timestampIso);
  const last = Date.parse(samples.at(-1).timestampIso);
  if (!(last > first)) return null;
  const values = numeric.map((sample) => incidentReading(sample, metric));
  const min = Math.min(...values);
  const span = Math.max(Math.max(...values) - min, 1);
  const position = (timestamp) => 10 + (timestamp - first) / (last - first) * 460;
  const svgNode = (name, attrs) => {
    const node = document.createElementNS('http://www.w3.org/2000/svg', name);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, value);
    return node;
  };
  const figure = el('figure', 'evidence-chart');
  const svg = svgNode('svg', { viewBox: '0 0 480 94', 'aria-hidden': 'true' });
  for (const y of [12, 37, 62, 87]) svg.append(svgNode('line', { x1: 10, x2: 470, y1: y, y2: y, class: 'evidence-grid' }));
  if (eventTime >= first && eventTime <= last) {
    const x = position(eventTime);
    svg.append(svgNode('line', { x1: x, x2: x, y1: 12, y2: 87, class: 'evidence-event' }));
  }
  let previous = null;
  const points = samples.map((sample) => {
    const timestamp = Date.parse(sample.timestampIso);
    const value = incidentReading(sample, metric);
    if (!Number.isFinite(value) || !Number.isFinite(timestamp)) { previous = null; return ''; }
    const command = previous !== null && timestamp - previous <= 15000 ? 'L' : 'M';
    previous = timestamp;
    return command + position(timestamp).toFixed(1) + ' ' + (86 - (value - min) / span * 72).toFixed(1);
  });
  svg.append(svgNode('path', { d: points.join(' '), class: 'evidence-line' }));
  const times = el('div', 'evidence-times');
  times.append(el('span', '', formatted(time, first)), el('span', '', formatted(time, last)));
  figure.append(el('figcaption', '', label), svg, times);
  return figure;
}

function readingsSection(sample) {
  const readings = [
    ['CPU', sample.cpuUsagePct, ' %'], ['CPU sıcaklığı', sample.cpuTempC, ' °C'],
    ['GPU yükü', sample.gpuLoadPct, ' %'], ['GPU sıcaklığı', sample.gpuTempC, ' °C'],
    ['Fan', sample.gpuFanPct, ' %'], ['GPU gücü', sample.gpuPowerW, ' W'],
    ['RAM', sample.ramUsagePct, ' %'], ['Disk doluluğu', sample.diskMaxUsagePct, ' %'],
  ].filter(([, value]) => Number.isFinite(value));
  const dl = el('dl', 'evidence-readings');
  for (const [label, value, suffix] of readings) {
    const item = el('div');
    item.append(el('dt', 'muted', label), el('dd', '', reading(value, suffix)));
    dl.append(item);
  }
  return dl;
}

const evidenceKeys = {
  gpuTempC: ['GPU sıcaklığı', ' °C'], tempSlopePerMin: ['Sıcaklık artışı', ' °C/dk'],
  durationSeconds: ['Ölçülen süre', ' sn'], gpuLoadPct: ['GPU yükü', ' %'], gpuFanPct: ['Fan hızı', ' %'],
  ramUsagePct: ['Bellek kullanımı', ' %'], swapPct: ['Takas belleği', ' %'], diskTotalMbS: ['Disk aktarımı', ' MB/sn'],
  diskMaxUsagePct: ['Disk doluluğu', ' %'], rmsZ: ['Birleşik sapma puanı', ''], maxAbsZ: ['En büyük sapma puanı', ''],
  vramPct: ['Video belleği kullanımı', ' %'], gpuVramPct: ['Video belleği kullanımı', ' %'],
  gpuPowerW: ['GPU gücü', ' W'], gpuClockMhz: ['GPU saat hızı', ' MHz'], clockDropPct: ['Saat hızı düşüşü', ' %'],
};

function renderEvidence(panel, evidence, alert, windowsEvents, explanation) {
  const samples = evidence.samples || [];
  const at = timeOf(alert);
  const section = el('section', 'diagnostic-section');
  section.append(el('h3', '', 'Olay çevresindeki ölçümler'));
  if (samples.length) {
    const closest = samples.reduce((best, row) =>
      Math.abs(Date.parse(row.timestampIso) - at) < Math.abs(Date.parse(best.timestampIso) - at) ? row : best);
    section.append(el('p', 'muted', 'En yakın kayıt · ' + formatted(date, closest.timestampIso)
      + (workloads[closest.workloadState] ? ' · ' + workloads[closest.workloadState] : '')));
    for (const key of explanation.keys) {
      const [label, unit] = incidentMetricLabel(key);
      const value = incidentReading(closest, key);
      if (Number.isFinite(value)) {
        section.append(el('p', 'incident-reading', label + ' · ' + reading(value, unit)));
      }
      const chart = lineChart(samples, key, label + ' (' + unit.trim() + ')', at);
      if (chart) section.append(chart);
    }
    const sensors = el('details', 'incident-details');
    sensors.append(el('summary', '', 'Diğer sensör ölçümleri'), readingsSection(closest));
    section.append(sensors);
  } else section.append(el('p', 'muted', 'Bu olayın çevresinde saklanmış ölçüm yok.'));
  panel.append(section);

  if (alert.component === 'RAM' || explanation.keys.includes('ramUsagePct')) {
    const processSection = el('section', 'diagnostic-section');
    processSection.append(el('h3', '', 'Olay anında bellek kullanan uygulamalar'));
    const entries = evidence.memory?.processes || [];
    if (!entries.length) processSection.append(el('p', 'muted', 'Bu olay için süreç ölçümü bulunamadı.'));
    for (const process of entries) {
      const line = el('div', 'process-row');
      const identity = el('div', 'process-identity');
      const applicationName = processApplicationName(process.name);
      identity.append(
        el('strong', '', applicationName ?? process.name),
        el('span', 'muted process-executable', applicationName ? process.name : 'Uygulama adı tanınmadı'),
      );
      line.append(identity, el('strong', 'process-memory', Number.isFinite(process.estimatedGb) ?
        '≈ ' + reading(process.estimatedGb, ' GB') : reading(process.memoryPct, ' %')));
      processSection.append(line);
    }
    panel.append(processSection);
  }
  const nearby = (windowsEvents || []).filter((event) => {
    const position = Number(event.occurredAtMs ?? Date.parse(event.occurredAtIso));
    return position >= Date.parse(evidence.fromIso) && position <= Date.parse(evidence.toIso);
  });
  const eventSection = el('section', 'diagnostic-section');
  eventSection.append(el('h3', '', 'Aynı aralıktaki Windows kayıtları'));
  if (!nearby.length) eventSection.append(el('p', 'muted', 'Yüklenen Windows donanım kayıtlarında eşleşme yok.'));
  for (const event of nearby) {
    const summary = [event.source, 'Olay ' + event.eventId, formatted(date, event.occurredAtIso)].filter(Boolean).join(' · ');
    eventSection.append(el('p', '', summary), el('p', 'muted', event.message));
  }
  panel.append(eventSection);
}

function mountAlerts(root, ctx) {
  const heading = title('Uyarı merkezi', 'Donanım uyarılarını ve ilgili ölçümleri tek yerden inceleyin.', 'Olay günlüğü');
  root.append(heading);
  const totals = el('div', 'diagnostic-totals');
  const layout = el('div', 'diagnostic-layout');
  const listPanel = el('section', 'panel diagnostic-list-panel');
  const detail = el('article', 'panel diagnostic-detail');
  const facets = el('div', 'diagnostic-facets');
  const search = el('input');
  search.type = 'search';
  search.placeholder = 'Uyarılarda ara';
  search.setAttribute('aria-label', search.placeholder);
  const period = makeSelect('Tarih', [['all', 'Tüm tarihler'], ['1', 'Son 24 saat'], ['7', 'Son 7 gün'], ['30', 'Son 30 gün']]);
  const severity = makeSelect('Önem düzeyi', [['all', 'Tüm önem düzeyleri'], ...Object.entries(severities).map(([value, [label]]) => [value, label])]);
  const component = makeSelect('Bileşen', [['all', 'Tüm bileşenler'], ...Object.entries(components)]);
  const filters = el('div', 'segmented diagnostic-segments');
  const states = [['all', 'Tümü'], ['active', 'Aktif'], ['history', 'Geçmiş'], ['critical', 'Kritik'], ['info', 'Bilgi'], ['test', 'Test']];
  const list = el('div', 'diagnostic-timeline');
  listPanel.append(filters, facets, list);
  facets.append(search, period, severity, component);
  layout.append(listPanel, detail);
  root.append(totals, layout);

  let groups = { active: [], history: [] };
  let fingerprint = '';
  let loaded = [];
  let events = [];
  let loading = true;
  let loadError = false;
  let selectedId = Number(ctx.params?.get('id'));
  let tab = 'all';
  let evidenceRequest = 0;
  let lastDetailKey;
  const hostQuery = ctx.host ? '&host=' + encodeURIComponent(ctx.host) : '';
  const listUrl = 'analysis/alerts?limit=500' + hostQuery;
  const eventUrl = 'telemetry/errors?limit=500' + hostQuery;
  const filterButtons = new Map(states.map(([id, label]) => [id, button(label, () => {
    tab = id;
    render();
  })]));
  filters.append(...filterButtons.values());

  function renderDetail(alert, active) {
    const key = alert ? [alert.id, active, alert.acknowledged].join(':') : 'none';
    if (key === lastDetailKey) return;
    lastDetailKey = key;
    const request = ++evidenceRequest;
    detail.replaceChildren();
    if (!alert) {
      detail.append(el('h2', '', 'Olay ayrıntısı'), el('p', 'muted', 'Ölçümleri ve olayın nedenini görmek için listeden bir kayıt seçin.'));
      return;
    }
    const meta = el('div', 'diagnostic-meta');
    meta.append(pill(...describeSeverity(alert)), el('span', 'muted', formatted(date, timeOf(alert))));
    const explanation = explainAlert(alert);
    detail.append(meta, el('h2', '', explanation.title), el('p', '', explanation.summary));
    if (explanation.meaning) detail.append(el('p', 'muted incident-meaning', explanation.meaning));
    const componentLabel = components[alert.component] || alert.component || 'Sistem';
    detail.append(el('p', 'diagnostic-context', componentLabel + ' · ' +
      (isTest(alert) ? 'Bildirim denemesi' : active ? 'Aktif listede' : alert.acknowledged ? 'İncelendi' : 'Geçmiş kayıt')));
    if (isTest(alert)) return;

    const actions = el('div', 'diagnostic-actions');
    actions.append(button('Grafikte aç', () => ctx.go('gecmis', { timestamp: String(timeOf(alert)) })));
    const related = explanation.keys.map((key) => incidentMetricLabel(key)[0]).join(', ');
    actions.append(button('Asistana sor', () => ctx.go('asistan', {
      alertId: String(alert.id),
      question: (related || componentLabel) + ' hakkında kaydedilen uyarıları ve ölçümleri açıkla.',
    })));
    if (active) {
      actions.append(button('İncelendi olarak işaretle', async (event) => {
        const action = event.currentTarget;
        action.disabled = true;
        try {
          await ctx.api('analysis/alerts/' + alert.id + '/ack', { method: 'PATCH' });
          await ctx.refresh();
        } catch { if (!ctx.signal.aborted) action.textContent = 'İşlem başarısız, tekrar dene'; }
        finally { action.disabled = false; }
      }));
    }
    detail.append(actions);
    const wait = el('p', 'muted diagnostic-loading', 'Olay ölçümleri yükleniyor…');
    detail.append(wait);
    const technical = el('details', 'incident-details');
    technical.append(el('summary', '', 'Teknik ayrıntılar'));
    if (alert.description) technical.append(el('p', 'muted', alert.description));
    if (alert.metrics?.zScores && (Number.isFinite(alert.metrics.rmsZ) || Number.isFinite(alert.metrics.maxAbsZ))) {
      technical.append(el('p', 'muted',
        'Z puanları ölçümlerin karşılaştırma grubundan ne kadar farklı olduğunu gösterir. RMS Z genel farkı, en büyük Z puanı ise en belirgin farkı özetler.'));
    }
    const metrics = el('dl', 'evidence-readings');
    for (const [key, value] of Object.entries(alert.metrics || {})) {
      if (!evidenceKeys[key] || !Number.isFinite(value)) continue;
      const [label, unit] = evidenceKeys[key];
      const item = el('div');
      item.append(el('dt', 'muted', label), el('dd', '', reading(value, unit)));
      metrics.append(item);
    }
    if (metrics.children.length) technical.append(metrics);
    detail.append(technical);
    void ctx.api('telemetry/alert-context/' + alert.id).then((evidence) => {
      if (ctx.signal.aborted || request !== evidenceRequest) return;
      wait.remove();
      renderEvidence(detail, evidence, alert, events, explanation);
      detail.append(technical);
    }).catch(() => {
      if (!ctx.signal.aborted && request === evidenceRequest) wait.textContent = 'Olay ölçümleri alınamadı.';
    });
  }

  function render() {
    const active = new Set(groups.active.filter((alert) => !isTest(alert)).map((alert) => alert.id));
    const merged = Array.from(new Map([...loaded, ...groups.history, ...groups.active].map((alert) => [alert.id, alert])).values())
      .filter(alert => alert.category !== 'MULTIVARIATE_ZSCORE' || alert.severity !== 'INFO');
    const critical = merged.filter((alert) => !isTest(alert) && alert.severity === 'CRITICAL').length;
    const stats = [[active.size, 'Aktif uyarı'], [critical, 'Kritik kayıt'], [merged.filter(isTest).length, 'Test bildirimi']];
    totals.replaceChildren(...stats.map(([count, label]) => {
      const item = el('div', 'panel diagnostic-stat');
      item.append(el('span', 'muted', label), el('strong', '', loading && !merged.length ? '—' : reading(count)));
      return item;
    }));

    for (const [id, node] of filterButtons) node.setAttribute('aria-pressed', String(tab === id));
    const term = search.value.trim().toLocaleLowerCase('tr-TR');
    const start = period.value === 'all' ? -Infinity : Date.now() - Number(period.value) * 86400000;
    const filtered = merged.filter((alert) => {
      const explanation = explainAlert(alert);
      const text = [explanation.title, explanation.summary, alert.title, alert.description, components[alert.component]].join(' ').toLocaleLowerCase('tr-TR');
      const matches = tab === 'all' || (tab === 'active' && active.has(alert.id)) ||
        (tab === 'history' && !active.has(alert.id) && !isTest(alert) && alert.severity !== 'INFO') ||
        (tab === 'critical' && !isTest(alert) && alert.severity === 'CRITICAL') ||
        (tab === 'info' && alert.severity === 'INFO') || (tab === 'test' && isTest(alert));
      return matches && text.includes(term) && timeOf(alert) >= start &&
        (severity.value === 'all' || severity.value === alert.severity) &&
        (component.value === 'all' || component.value === alert.component);
    }).sort((a, b) => timeOf(b) - timeOf(a) || b.id - a.id);

    const selected = filtered.find((alert) => alert.id === selectedId) || (!selectedId ? filtered[0] : null);
    list.replaceChildren();
    if (!filtered.length) list.append(el('p', 'empty muted', loading ? 'Kayıtlar yükleniyor…' : loadError ? 'Kayıtlar alınamadı.' : 'Bu filtrelere uyan kayıt yok.'));
    for (const alert of filtered) {
      const row = button('', () => {
        selectedId = alert.id;
        render();
        list.querySelector('[aria-pressed="true"]')?.focus();
        if (matchMedia('(max-width: 800px)').matches) detail.scrollIntoView({ block: 'start' });
      }, 'diagnostic-row');
      const [label, tone] = describeSeverity(alert);
      row.dataset.tone = tone;
      row.setAttribute('aria-pressed', String(alert.id === selected?.id));
      const labelBox = el('span', 'diagnostic-row-copy');
      labelBox.append(el('strong', '', explainAlert(alert).title), el('small', 'muted', formatted(date, timeOf(alert)) + ' · ' + (components[alert.component] || 'Sistem')));
      row.append(el('span', 'diagnostic-dot'), labelBox, pill(label, tone));
      list.append(row);
    }
    renderDetail(selected, selected ? active.has(selected.id) : false);
  }

  search.addEventListener('input', render);
  for (const control of [period, severity, component]) control.addEventListener('change', render);
  ctx.subscribe(({ alerts }) => {
    const next = alerts || { active: [], history: [] };
    const serialized = JSON.stringify([next.active.map((item) => item.id), next.history.map((item) => item.id)]);
    if (serialized !== fingerprint) {
      groups = next;
      fingerprint = serialized;
      render();
    }
  });
  void Promise.allSettled([ctx.api(listUrl), ctx.api(eventUrl)]).then(([alerts, windows]) => {
    if (ctx.signal.aborted) return;
    loaded = alerts.status === 'fulfilled' ? alerts.value || [] : [];
    events = windows.status === 'fulfilled' ? windows.value || [] : [];
    loadError = alerts.status === 'rejected';
    loading = false;
    lastDetailKey = null;
    render();
  });
}

function mountReports(root, ctx) {
  const heading = title('Sağlık raporları', 'Kayıtlı değerlendirmeleri ve donanım önerilerini inceleyin.', 'Sistem analizi');
  const controls = el('div', 'diagnostic-report-actions');
  const week = el('label', 'diagnostic-checkbox', 'Son 7 günü ekle');
  const checkbox = el('input');
  checkbox.type = 'checkbox';
  week.prepend(checkbox);
  const action = button('Rapor oluştur', generate, 'button button-primary');
  controls.append(week, action);
  heading.append(controls);
  const status = el('p', 'muted diagnostic-report-status');
  status.setAttribute('role', 'status');
  const layout = el('div', 'diagnostic-layout report-layout');
  const list = el('section', 'panel report-archive');
  const detail = el('article', 'panel diagnostic-detail report-detail');
  layout.append(list, detail);
  const tracking = el('details', 'panel diagnostic-detail');
  const summary = el('summary', '', 'Cihaz sağlığı ve erken uyarı sonuçları');
  const content = el('div', 'report-masthead');
  tracking.append(summary, content);
  root.append(heading, status, tracking, layout);
  let loadingTracking = false;
  tracking.addEventListener('toggle', async () => {
    if (!tracking.open || loadingTracking) return;
    loadingTracking = true;
    content.textContent = 'Ölçümler alınıyor…';
    try {
      const query = ctx.host ? '?host=' + encodeURIComponent(ctx.host) : '';
      const [device, results, profile] = await Promise.all(['diagnostics', 'outcomes', 'personal-profile']
        .map(name => ctx.api('telemetry/' + name + query)));
      if (ctx.signal.aborted) return;
      const body = el('div');
      body.append(el('h3', '', 'Kişisel kullanım profili'));
      for (const line of profile.text.split('\n')) body.append(el('p', '', line));
      body.append(button('Kişisel modeli sor', () => ctx.go('asistan', { question: 'Bilgisayarıma özel hibrit model ne söylüyor?' })));
      body.append(el('h3', '', 'Disk ve batarya'));
      if (!device) body.append(el('p', 'muted', 'Henüz tanılama kaydı yok.'));
      else {
        body.append(el('small', 'muted', formatted(date, device.measuredAt)));
        for (const item of [...device.disks, ...device.batteries]) body.append(el('p', '', item.text));
        if (!device.disks.length) body.append(el('p', 'muted', 'Disk sayaçlarına erişilemedi.'));
        if (!device.batteries.length) body.append(el('p', 'muted', 'Batarya kapasitesi bildirilmedi.'));
        body.append(button('Döküm analizini sor', () => ctx.go('asistan', { question: 'Son mavi ekran dökümlerini açıkla.' })));
      }
      const c = results.counts;
      body.append(el('h3', '', 'Erken uyarı takibi'),
        el('p', '', results.entries.length ? 'Son ' + results.entries.length + ' kayıtta ' + c.hit +
          ' hedef görüldü, ' + c.miss + ' görülmedi. ' + c.pending + ' takip sürüyor, ' + c.unknown + ' eksik ölçüm var.'
          : 'Henüz izlenecek tahmin yok.'),
        el('p', 'muted', 'RAM, GPU sıcaklığı ve VRAM için 10 dakika, disk durumu için 7 gün izlenir. Eşik aşılması tek başına arıza göstermez.'));
      const labels = { pending: 'İzleniyor', hit: 'Hedef görüldü', miss: 'Hedef görülmedi', unknown: 'Eksik ölçüm' };
      for (const row of results.entries.slice(0, 10)) {
        body.append(el('p', '', formatted(date, new Date(Number(row.startMs)).toISOString()) + ' · ' +
          row.target + ' · ' + labels[row.status] + (row.leadSeconds == null ? '' : ' (' + row.leadSeconds + ' sn sonra)')));
      }
      content.replaceChildren(body);
    } catch { content.textContent = 'Tanılama verileri alınamadı. Yeniden açarak tekrar dene.'; }
    finally { loadingTracking = false; }
  });
  let reports = [];
  let selectedId;
  let loading = true;
  let failed = false;

  function render() {
    const current = reports.find((entry) => entry.id === selectedId) || reports[0];
    list.replaceChildren(el('h2', '', 'Rapor arşivi'));
    if (!reports.length) list.append(el('p', 'muted', loading ? 'Raporlar yükleniyor…' : failed ? 'Raporlar alınamadı.' : 'Henüz kayıtlı rapor yok.'));
    const scores = reports.map((entry) => entry.healthScore).filter(Number.isFinite);
    if (scores.length) {
      const overview = el('div', 'report-distribution');
      overview.append(el('p', 'muted', 'Sağlık skoru dağılımı'));
      for (const [low, high] of [[0, 49], [50, 79], [80, 100]]) {
        const count = scores.filter((score) => score >= low && (high === 100 ? score <= high : score < high + 1)).length;
        const row = el('div', 'report-distribution-row');
        const bar = el('meter');
        bar.min = 0;
        bar.max = scores.length;
        bar.value = count;
        bar.setAttribute('aria-label', low + '–' + high + ' puan alan raporlar');
        row.append(el('span', '', low + '–' + high), bar, el('strong', '', reading(count)));
        overview.append(row);
      }
      list.append(overview);
    }
    for (const entry of reports) {
      const row = button('', () => { selectedId = entry.id; render(); list.querySelector('[aria-pressed="true"]')?.focus(); }, 'diagnostic-row report-row');
      row.setAttribute('aria-pressed', String(entry.id === current?.id));
      const text = el('span', 'diagnostic-row-copy');
      text.append(el('strong', '', entry.summaryTitle), el('small', 'muted', formatted(date, entry.createdAtIso)));
      row.append(text, pill(...(risks[entry.riskLevel] || risks.UNKNOWN)));
      list.append(row);
    }
    detail.replaceChildren();
    if (!current) {
      detail.append(el('h2', '', 'Donanım sağlık değerlendirmesi'), el('p', 'muted', 'Ölçümlerden bir değerlendirme oluşturmak için Rapor oluştur düğmesini kullanın.'));
      return;
    }
    const meta = el('div', 'diagnostic-meta');
    meta.append(pill(...(risks[current.riskLevel] || risks.UNKNOWN)), el('span', 'muted', methods[current.provider] || current.provider || 'Analiz'),
      el('span', 'muted', formatted(date, current.createdAtIso)));
    const masthead = el('div', 'report-masthead');
    masthead.append(el('h2', '', current.summaryTitle));
    if (Number.isFinite(current.healthScore)) {
      const score = el('div', 'report-score');
      score.append(el('strong', '', reading(current.healthScore)), el('small', 'muted', '/ 100'));
      masthead.append(score);
    }
    detail.append(meta, masthead, el('p', 'diagnostic-copy', current.executiveSummary));
    if (current.rootCauseAnalysis) {
      const section = el('details', 'incident-details diagnostic-section');
      section.append(el('summary', '', 'Teknik ölçüm değerlendirmesi'), el('p', 'diagnostic-copy', current.rootCauseAnalysis));
      detail.append(section);
    }
    if (current.healthSnapshot?.components) {
      const section = el('section', 'diagnostic-section');
      section.append(el('h3', '', 'Donanım alt puanları'));
      const dl = el('dl', 'evidence-readings');
      const labels = { cpu: 'İşlemci', gpu: 'Ekran kartı', ram: 'Bellek', disk: 'Disk', stability: 'Kararlılık' };
      for (const [key, label] of Object.entries(labels)) {
        const item = el('div');
        item.append(el('dt', 'muted', label), el('dd', '', reading(current.healthSnapshot.components[key], ' / 100')));
        dl.append(item);
      }
      section.append(dl);
      detail.append(section);
    }
    if (current.recommendations?.length) {
      const section = el('section', 'diagnostic-section');
      section.append(el('h3', '', 'Önerilen kontroller'));
      for (const item of current.recommendations) {
        const card = el('div', 'report-recommendation');
        card.append(el('strong', '', item.title), el('p', 'muted', item.action));
        section.append(card);
      }
      detail.append(section);
    }
  }

  async function generate() {
    action.disabled = true;
    status.textContent = 'Donanım ölçümleri değerlendiriliyor…';
    try {
      const report = await ctx.api('assistant/report', {
        method: 'POST', body: { ...(ctx.host ? { host: ctx.host } : {}), ...(checkbox.checked ? { period: '7d' } : {}) },
      });
      if (ctx.signal.aborted) return;
      reports = [report, ...reports.filter((item) => item.id !== report.id)];
      selectedId = report.id;
      status.textContent = 'Rapor kaydedildi.';
      render();
    } catch { if (!ctx.signal.aborted) status.textContent = 'Rapor oluşturulamadı. Yeniden deneyebilirsiniz.'; }
    finally { action.disabled = false; }
  }

  render();
  void ctx.api('assistant/reports?limit=50' + (ctx.host ? '&host=' + encodeURIComponent(ctx.host) : '')).then((items) => {
    if (ctx.signal.aborted) return;
    const byId = new Map([...(items || []), ...reports].map((entry) => [entry.id, entry]));
    reports = Array.from(byId.values()).sort((a, b) => b.id - a.id);
  }).catch(() => { failed = true; }).finally(() => {
    if (!ctx.signal.aborted) { loading = false; render(); }
  });
}

export function mount(root, ctx) {
  if (ctx.route === 'raporlar') mountReports(root, ctx);
  else mountAlerts(root, ctx);
}
