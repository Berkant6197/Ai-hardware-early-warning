import { explainAlert } from './studio-alert-copy.js';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const periods = [
  ['5 dk', 5 * MINUTE, null, 5],
  ['15 dk', 15 * MINUTE, null, 15],
  ['1 sa', HOUR, null, 60],
  ['6 sa', 6 * HOUR, '1m', 365],
  ['24 sa', DAY, '1h', 26],
  ['7 gün', 7 * DAY, '1h', 170],
  ['30 gün', 30 * DAY, '1d', 32],
  ['60 gün', 60 * DAY, '1d', 62],
  ['90 gün', 90 * DAY, '1d', 92],
  ['1 yıl', 365 * DAY, '1d', 367],
];
const windows = { '1m': MINUTE, '1h': HOUR, '1d': DAY };
const resolutionNames = { '1m': 'Dakikalık özet', '1h': 'Saatlik özet', '1d': 'Günlük özet' };
const series = [
  { name: 'CPU sıcaklığı', raw: 'cpuTempC', avg: 'cpuTempAvg', max: 'cpuTempMax', unit: '°C', color: '#71a9ff' },
  { name: 'GPU sıcaklığı', raw: 'gpuTempC', avg: 'gpuTempAvg', max: 'gpuTempMax', unit: '°C', color: '#53dfc8' },
  { name: 'CPU kullanımı', raw: 'cpuUsagePct', avg: 'cpuAvg', max: 'cpuMax', unit: '%', color: '#be9af9' },
  { name: 'GPU kullanımı', raw: 'gpuLoadPct', avg: 'gpuLoadAvg', max: 'gpuLoadMax', unit: '%', color: '#f2be6f' },
  { name: 'RAM kullanımı', raw: 'ramUsagePct', avg: 'ramAvg', max: 'ramMax', unit: '%', color: '#f18ea3' },
  { name: 'Sağlık skoru', raw: null, avg: 'healthScore', max: null, unit: '/100', color: '#aadb84' },
];
const num = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 1 });
const date = new Intl.DateTimeFormat('tr-TR', { dateStyle: 'medium', timeStyle: 'short' });
const time = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit' });
const day = new Intl.DateTimeFormat('tr-TR', { month: 'short', day: 'numeric' });
const reading = (n, unit = '') => Number.isFinite(n) ? `${num.format(n)}${unit ? ' ' + unit : ''}` : '—';
const node = (tag, text, className) => {
  const el = document.createElement(tag);
  if (text) el.textContent = text;
  if (className) el.className = className;
  return el;
};
function svgNode(tag, attrs) {
  const el = document.createElementNS('http://www.w3.org/2000/svg', tag);
  Object.entries(attrs).forEach(([key, value]) => el.setAttribute(key, value));
  return el;
}

export function mount(root, ctx) {
  root.innerHTML = `
    <section class="history-view">
      <header class="page-heading history-head">
        <div><p class="eyebrow">TELEMETRİ ARŞİVİ</p><h1>Geçmiş ve Analiz</h1>
        <p class="muted">Sıcaklık, kullanım ve olay kayıtlarını aynı zaman çizelgesinde incele.</p></div>
        <button class="button history-refresh" type="button">Yenile</button>
      </header>
      <section class="panel history-plot">
        <div class="history-toolbar"><div><h2>Ölçüm zaman çizelgesi</h2><p class="muted history-resolution"></p></div>
          <div class="history-range segmented" role="group" aria-label="Zaman aralığı"></div></div>
        <div class="history-tools"><div class="history-series" role="group" aria-label="Grafik serileri"></div>
          <div class="history-zoom" role="group" aria-label="Grafik görünümü">
            <button type="button" class="button" data-zoom="out" aria-label="Uzaklaştır">−</button>
            <button type="button" class="button" data-zoom="in" aria-label="Yakınlaştır">+</button>
            <button type="button" class="button" data-zoom="reset">Sıfırla</button>
          </div>
        </div>
        <p class="muted history-status" role="status"></p>
        <div class="history-graph">
          <svg viewBox="0 0 1000 270" preserveAspectRatio="none" aria-hidden="true"></svg>
          <div class="history-pointer" hidden><i></i><div class="history-tooltip"></div></div>
        </div>
        <input class="history-cursor" type="range" min="0" max="0" value="0" aria-label="Grafikte ölçüm seç">
        <div class="history-axis"></div>
        <p class="muted history-key"><span class="history-load-key"></span> Yük kaydı bulunan bölüm <span class="history-event-key"></span> Olay kaydı</p>
        <div class="history-stats"></div>
      </section>
      <div class="history-lower">
        <section class="panel history-events"><h2>Olay zaman çizelgesi</h2><p class="muted">Bir kaydı seçerek grafikte olay saatine odaklan.</p><div class="history-event-list"></div></section>
        <section class="panel history-week"><h2>Haftalık özet</h2><p class="muted history-week-date"></p><div class="history-week-cards"></div></section>
      </div>
    </section>`;
  const select = (selector) => root.querySelector(selector);
  const active = new Set(series.slice(0, 2));
  const timeline = select('.history-event-list');
  const svg = select('.history-graph svg');
  const pointer = select('.history-pointer');
  const tooltip = select('.history-tooltip');
  const cursor = select('.history-cursor');
  const status = select('.history-status');
  const rangeControls = select('.history-range');
  const zoomIn = select('[data-zoom="in"]');
  const zoomOut = select('[data-zoom="out"]');
  const zoomReset = select('[data-zoom="reset"]');
  const timestampParam = ctx.params?.get?.('timestamp') ?? ctx.params?.timestamp;
  const stamp = Number(timestampParam) || Date.parse(timestampParam);
  let selected = Number.isFinite(stamp) ? Math.max(2, periods.findIndex(([, span]) => Date.now() - stamp <= span)) : 2;
  if (Number.isFinite(stamp) && Date.now() - stamp > 365 * DAY) selected = periods.length - 1;
  let entries = [];
  let events = [];
  let visible = [];
  let full = [0, 0];
  let view = [0, 0];
  let sequence = 0;
  let controller;
  let host = ctx.host;
  let loading = false;
  let eventsAvailable = true;
  let pendingFocus = Number.isFinite(stamp) ? stamp : null;

  const api = (path, params, signal) => ctx.api(`${path}?${new URLSearchParams({ ...params, ...(host ? { host } : {}) })}`, { signal });
  for (const [index, [label]] of periods.entries()) {
    const button = node('button', label);
    button.type = 'button';
    button.addEventListener('click', () => {
      selected = index;
      pendingFocus = null;
      load();
    });
    rangeControls.append(button);
  }
  for (const item of series) {
    const button = node('button', item.name);
    button.type = 'button';
    button.style.setProperty('--series-color', item.color);
    button.addEventListener('click', () => {
      if (active.has(item)) active.delete(item);
      else active.add(item);
      draw();
    });
    select('.history-series').append(button);
  }

  function draw() {
    const source = periods[selected][2];
    rangeControls.querySelectorAll('button').forEach((button, index) => button.setAttribute('aria-pressed', index === selected));
    select('.history-series').querySelectorAll('button').forEach((button, index) => {
      button.disabled = !source && !series[index].raw;
      button.setAttribute('aria-pressed', !button.disabled && active.has(series[index]));
    });
    select('.history-resolution').textContent = source ? resolutionNames[source] + ' · Noktalar pencere ortalamasıdır' : 'Ham sensör verisi';
    visible = entries.filter((entry) => entry.t >= view[0] && entry.t <= view[1]);
    const drawn = series.filter((item) => active.has(item) && (source || item.raw));
    const max = Math.max(100, ...visible.flatMap((entry) => drawn.map((item) => entry.values.get(item) ?? 0)));
    const ceil = Math.ceil(max / 20) * 20;
    const x = (stamp) => (stamp - view[0]) / Math.max(view[1] - view[0], 1) * 1000;
    const y = (value) => 244 - value / ceil * 224;
    pointer.hidden = true;
    cursor.max = String(Math.max(0, visible.length - 1));
    cursor.value = '0';
    cursor.disabled = !visible.length;
    zoomIn.disabled = view[1] - view[0] <= (source ? windows[source] * 4 : MINUTE);
    zoomOut.disabled = zoomReset.disabled = view[0] === full[0] && view[1] === full[1];
    svg.replaceChildren();
    const defs = svgNode('defs', {});
    svg.append(defs);
    for (let value = 0; value <= ceil; value += ceil / 5) {
      const pos = y(value);
      svg.append(svgNode('line', { x1: 0, y1: pos, x2: 1000, y2: pos, class: 'history-gridline' }));
      const label = svgNode('text', { x: 8, y: pos - 5, class: 'history-svg-label' });
      label.textContent = String(Math.round(value));
      svg.append(label);
    }
    const maximumGap = source ? windows[source] * 1.15 : 15_000;
    const bands = [];
    for (const entry of visible) {
      if (!entry.loaded) continue;
      const last = bands.at(-1);
      if (last && entry.t - last[1] <= (source ? windows[source] : 3000)) last[1] = entry.t;
      else bands.push([entry.t, entry.t]);
    }
    for (const [start, end] of bands) {
      svg.append(svgNode('rect', { x: x(start), y: 20, width: Math.min(1000 - x(start), Math.max(1, x(end + (source ? windows[source] : 2000)) - x(start))), height: 224, class: 'history-load-band' }));
    }
    for (const [index, item] of drawn.entries()) {
      const gradient = svgNode('linearGradient', { id: `history-fill-${index}`, x1: 0, x2: 0, y1: 0, y2: '100%' });
      gradient.append(svgNode('stop', { offset: 0, 'stop-color': item.color, 'stop-opacity': '.19' }), svgNode('stop', { offset: 1, 'stop-color': item.color, 'stop-opacity': '0' }));
      defs.append(gradient);
      const segments = [];
      let current = [];
      for (const entry of visible) {
        const val = entry.values.get(item);
        if (!Number.isFinite(val) || (current.length && entry.t - current.at(-1).t > maximumGap)) {
          if (current.length) segments.push(current);
          current = [];
        }
        if (Number.isFinite(val)) current.push({ t: entry.t, x: x(entry.t), y: y(val) });
      }
      if (current.length) segments.push(current);
      for (const segment of segments) {
        if (segment.length === 1) {
          svg.append(svgNode('circle', { cx: segment[0].x, cy: segment[0].y, r: 3, fill: item.color }));
          continue;
        }
        const points = segment.map((point, i) => `${i ? 'L' : 'M'}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' ');
        svg.append(svgNode('path', { d: `${points} L${segment.at(-1).x},244 L${segment[0].x},244 Z`, fill: `url(#history-fill-${index})` }));
        svg.append(svgNode('path', { d: points, stroke: item.color, fill: 'none', 'stroke-width': 2, 'vector-effect': 'non-scaling-stroke' }));
      }
    }
    const eventBuckets = new Set();
    for (const event of events) {
      if (event.t < view[0] || event.t > view[1]) continue;
      const pos = x(event.t);
      const bucket = Math.floor(pos / 6);
      if (eventBuckets.has(bucket)) continue;
      eventBuckets.add(bucket);
      svg.append(svgNode('line', { x1: pos, y1: 20, x2: pos, y2: 244, class: 'history-event-line' }));
    }
    const axis = select('.history-axis');
    axis.replaceChildren(...Array.from({ length: 5 }, (_, i) => node('span', (view[1] - view[0] > DAY ? day : time).format(view[0] + (view[1] - view[0]) * i / 4))));
    drawStats(drawn, source);
    if (!loading) status.textContent = !entries.length ? 'Bu aralıkta kayıtlı ölçüm yok.' : !visible.length ? 'Grafiğin bu bölümünde ölçüm yok.' : !drawn.length ? 'Bir ölçüm serisi seç.' : '';
  }

  function drawStats(drawn, source) {
    const grid = select('.history-stats');
    grid.replaceChildren(...drawn.map((item) => {
      const data = visible.filter((entry) => Number.isFinite(entry.values.get(item)));
      const vals = data.map((entry) => entry.values.get(item));
      const sum = data.reduce((acc, entry) => acc + entry.values.get(item) * entry.weight(item), 0);
      const count = data.reduce((acc, entry) => acc + entry.weight(item), 0);
      const peaks = source && item.max ? data.map((entry) => entry.raw[item.max]).filter(Number.isFinite) : vals;
      const cell = node('div', '', 'history-stat');
      cell.style.setProperty('--series-color', item.color);
      cell.append(node('strong', item.name));
      const terms = [source ? 'En düşük özet' : 'En düşük', 'Ortalama', source && !item.max ? 'En yüksek özet' : 'En yüksek'];
      const values = [vals.length ? Math.min(...vals) : null, count ? sum / count : null, peaks.length ? Math.max(...peaks) : null];
      const details = node('dl');
      for (let i = 0; i < terms.length; i++) {
        const detail = node('div');
        detail.append(node('dt', terms[i]), node('dd', reading(values[i], item.unit)));
        details.append(detail);
      }
      cell.append(details);
      return cell;
    }));
  }

  function drawEvents() {
    const shown = events.filter((event) => event.t >= full[0] && event.t <= full[1]);
    timeline.replaceChildren();
    if (!shown.length) {
      timeline.append(node('p', loading ? 'Olaylar yükleniyor…'
        : eventsAvailable ? 'Bu zaman aralığında kayıtlı olay yok.' : 'Olay kayıtları şu anda alınamadı.', 'muted'));
    }
    for (const event of shown.slice(0, 80)) {
      const row = node('div', '', 'history-event');
      row.dataset.level = event.severity;
      const button = node('button', '', 'history-event-focus');
      button.type = 'button';
      button.append(node('time', date.format(event.t)), node('strong', event.title));
      button.addEventListener('click', () => { zoom(4, event.t); select('.history-plot').scrollIntoView({ block: 'nearest' }); });
      row.append(button);
      if (event.id != null) {
        const details = node('button', 'Ayrıntı', 'button');
        details.type = 'button';
        details.addEventListener('click', () => ctx.go('uyarilar', { id: event.id }));
        row.append(details);
      }
      timeline.append(row);
    }
    if (shown.length > 80) timeline.append(node('p', `En yeni 80 kayıt gösteriliyor · ${shown.length} kayıt`, 'muted'));
  }

  function drawWeek(week, scoreSeries) {
    const grid = select('.history-week-cards');
    const label = select('.history-week-date');
    grid.replaceChildren();
    if (!week?.sampleCount) {
      label.textContent = week === null ? 'Haftalık özet şu anda alınamadı.' : 'Kayıtlı haftalık özet bulunamadı.';
      return;
    }
    label.textContent = `${date.format(Date.parse(week.windowStartIso))} – ${date.format(Date.parse(week.windowEndIso))}`;
    const scores = scoreSeries.filter((entry) => Number.isFinite(entry.healthScore) && Date.parse(entry.windowEndIso) <= Date.parse(week.windowEndIso) && Date.parse(entry.windowStartIso) >= Date.parse(week.windowStartIso)).reverse();
    const stats = [
      ['Gözlemlenen süre', week.observedMinutes, 'dk'], ['Ölçüm', week.sampleCount], ['Yük altındaki ölçüm', week.underLoadSampleCount],
      ['CPU tepe sıcaklığı', week.cpuTempMax, '°C'], ['GPU tepe sıcaklığı', week.gpuTempMax, '°C'], ['Ortalama CPU', week.cpuAvg, '%'],
      ['Ortalama GPU', week.gpuLoadAvg, '%'], ['Ortalama RAM', week.ramAvg, '%'], ['Uyarı', week.warningCount],
      ['Kritik olay', week.criticalCount], ['Donanım olayı', week.errorCount],
    ];
    for (const [name, value, unit] of stats) {
      const cell = node('div');
      cell.append(node('small', name), node('strong', reading(value, unit)));
      grid.append(cell);
    }
    if (scores.length > 1) {
      const cell = node('div');
      cell.append(node('small', 'İlk ve son saatlik sağlık skoru'), node('strong', `${reading(scores[0].healthScore)} → ${reading(scores.at(-1).healthScore)}`));
      grid.append(cell);
    }
  }

  function setPointer(index) {
    const entry = visible[index];
    if (!entry) { pointer.hidden = true; return; }
    const pct = (entry.t - view[0]) / Math.max(1, view[1] - view[0]) * 100;
    pointer.hidden = false;
    pointer.style.left = `${pct}%`;
    pointer.classList.toggle('is-right', pct > 66);
    tooltip.replaceChildren(node('time', date.format(entry.t)));
    for (const item of active) {
      if (!periods[selected][2] && !item.raw) continue;
      const line = node('div');
      line.append(node('span', item.name), node('strong', reading(entry.values.get(item), item.unit)));
      tooltip.append(line);
    }
    cursor.value = String(index);
    cursor.setAttribute('aria-valuetext', tooltip.textContent);
  }

  function zoom(factor, focus = (view[0] + view[1]) / 2) {
    const source = periods[selected][2];
    const available = full[1] - full[0];
    const span = Math.min(available, Math.max(source ? windows[source] * 4 : MINUTE, (view[1] - view[0]) / factor));
    const from = Math.max(full[0], Math.min(full[1] - span, focus - span / 2));
    view = [from, from + span];
    draw();
  }
  zoomIn.addEventListener('click', () => zoom(2));
  zoomOut.addEventListener('click', () => zoom(0.5));
  zoomReset.addEventListener('click', () => { view = [...full]; draw(); });
  select('.history-graph').addEventListener('pointermove', (event) => {
    if (!visible.length) return;
    const rect = svg.getBoundingClientRect();
    const target = view[0] + (event.clientX - rect.left) / rect.width * (view[1] - view[0]);
    let low = 0;
    let high = visible.length - 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (visible[mid].t < target) low = mid + 1;
      else high = mid;
    }
    if (low && Math.abs(visible[low - 1].t - target) < Math.abs(visible[low].t - target)) low--;
    setPointer(low);
  });
  select('.history-graph').addEventListener('pointerleave', () => { if (document.activeElement !== cursor) pointer.hidden = true; });
  cursor.addEventListener('input', () => setPointer(Number(cursor.value)));
  cursor.addEventListener('focus', () => setPointer(Number(cursor.value)));
  cursor.addEventListener('blur', () => { pointer.hidden = true; });
  select('.history-refresh').addEventListener('click', () => load(true));

  let supplementary;
  function loadSupplementary(force) {
    if (supplementary && !force) return supplementary;
    const signal = ctx.signal;
    supplementary = Promise.allSettled([
      api('analysis/alerts', { limit: 500 }, signal),
      api('telemetry/errors', { limit: 100 }, signal),
      api('telemetry/summaries', { window: '1w', limit: 1 }, signal),
      api('telemetry/summaries', { window: '1h', limit: 170 }, signal),
    ]).then((results) => results.map((result) => result.status === 'fulfilled' ? result.value : null));
    return supplementary;
  }

  async function load(force = false) {
    const request = ++sequence;
    controller?.abort();
    controller = new AbortController();
    const [label, span, source, limit] = periods[selected];
    const end = Date.now();
    full = [end - span, end];
    view = [...full];
    loading = true;
    entries = [];
    events = [];
    draw();
    drawEvents();
    status.textContent = `Ölçümler yükleniyor · ${label}`;
    try {
      const [data, [alerts, errors, weeks, hours]] = await Promise.all([
        source
          ? api('telemetry/summaries', { window: source, limit }, controller.signal)
          : api('telemetry/history', { minutes: limit, limit: 2000 }, controller.signal),
        loadSupplementary(force),
      ]);
      if (request !== sequence || ctx.signal?.aborted) return;
      entries = data.map((raw) => ({
        t: source ? Date.parse(raw.windowStartIso) : (raw.timestampMs ?? Date.parse(raw.timestampIso)),
        values: new Map(series.map((item) => [item, source ? raw[item.avg] : raw[item.raw]])),
        weight: (item) => source ? (raw.sensorCounts?.[item.avg] ?? raw.sampleCount ?? 1) : 1,
        loaded: source ? raw.underLoadSampleCount > 0 : raw.cpuUsagePct >= 65 || raw.gpuLoadPct >= 65 || raw.diskReadMbS + raw.diskWriteMbS >= 120,
        raw,
      })).filter((entry) => entry.t >= full[0] && entry.t <= full[1]).sort((a, b) => a.t - b.t);
      eventsAvailable = Boolean(alerts && errors);
      events = [...(alerts ?? []).map((alert) => ({ t: alert.detectedAtMs || Date.parse(alert.detectedAtIso), title: explainAlert(alert).title, severity: alert.severity, id: alert.id })),
        ...(errors ?? []).map((error) => ({ t: Number(error.occurredAtMs) || Date.parse(error.occurredAtIso), title: `${error.source} · Olay ${error.eventId}`, severity: 'HARDWARE' }))]
        .filter((event) => Number.isFinite(event.t)).sort((a, b) => b.t - a.t);
      loading = false;
      draw();
      drawEvents();
      drawWeek(weeks === null ? null : weeks[0], hours ?? []);
      if (pendingFocus != null && pendingFocus >= full[0] && pendingFocus <= full[1]) {
        zoom(4, pendingFocus);
        pendingFocus = null;
      }
    } catch {
      if (request !== sequence || ctx.signal?.aborted) return;
      loading = false;
      status.textContent = 'Ölçümler alınamadı. Yenile ile tekrar dene.';
      eventsAvailable = false;
      drawEvents();
    }
  }

  load();
  const unsubscribe = ctx.subscribe?.(({ latest }) => {
    if (!host && latest?.host) {
      host = latest.host;
      load(true);
    }
  });
  return () => { sequence++; controller?.abort(); unsubscribe?.(); };
}
