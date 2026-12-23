import { explainAlert } from './studio-alert-copy.js';
import { hardwareCase } from './studio-hardware-case.js';

const number = new Intl.NumberFormat('tr-TR', { maximumFractionDigits: 1 });
const clock = new Intl.DateTimeFormat('tr-TR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const dateTime = new Intl.DateTimeFormat('tr-TR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const workloadLabels = {
  IDLE: 'Boşta', ACTIVE: 'Aktif kullanım', UNDER_LOAD: 'Yük altında',
  TRANSITION: 'Yük geçişi', INSUFFICIENT_DATA: 'Yeni ölçüm bekleniyor',
};
const statusLabels = { HEALTHY: 'Sistem sağlıklı', DEGRADED: 'Dikkat gerekiyor', CRITICAL: 'Kritik durum' };
const stateLabels = { WARNING: 'Uyarı', CRITICAL: 'Kritik', INFO: 'Bilgi' };

const palette = {
  cpu: '#9fb6cc',
  gpu: '#86cdb2',
  ram: '#c0afd8',
  disk: '#d6b07c',
};

const components = [
  { id: 'cpu', name: 'İşlemci', short: 'CPU', color: palette.cpu, key: 'cpuUsagePct', unit: '%', details: [
    ['Kullanım', 'cpuUsagePct', '%'], ['Sıcaklık', 'cpuTempC', '°C'], ['Frekans', 'cpuFreqMhz', 'MHz'],
    ['Fan', 'cpuFanRpm', 'RPM'],
  ] },
  { id: 'gpu', name: 'Ekran kartı', short: 'GPU', color: palette.gpu, key: 'gpuLoadPct', unit: '%', details: [
    ['Kullanım', 'gpuLoadPct', '%'], ['Sıcaklık', 'gpuTempC', '°C'], ['VRAM', 'gpuVramPct', '%'],
    ['Fan', 'gpuFanPct', '%'], ['Güç', 'gpuPowerW', 'W'],
  ] },
  { id: 'ram', name: 'Bellek', short: 'RAM', color: palette.ram, key: 'ramUsagePct', unit: '%', details: [
    ['Kullanım', 'ramUsagePct', '%'], ['Kullanılan', 'ramUsedGb', 'GB'], ['Kapasite', 'ramTotalGb', 'GB'],
  ] },
  { id: 'disk', name: 'Depolama', short: 'Disk', color: palette.disk, key: 'diskMaxUsagePct', unit: '%', details: [
    ['En dolu disk bölümü', 'diskMaxUsagePct', '%'], ['Okuma', 'diskReadMbS', 'MB/s'], ['Yazma', 'diskWriteMbS', 'MB/s'],
  ] },
];

const seriesByMode = {
  temperature: [
    { key: 'cpuTempC', label: 'İşlemci', color: palette.cpu, unit: '°C' },
    { key: 'gpuTempC', label: 'Ekran kartı', color: palette.gpu, unit: '°C' },
  ],
  usage: components.map(({ name: label, color, key, unit }) => ({ label, color, key, unit })),
  disk: [
    { key: 'diskReadMbS', label: 'Okuma', color: palette.cpu, unit: 'MB/s' },
    { key: 'diskWriteMbS', label: 'Yazma', color: palette.disk, unit: 'MB/s' },
  ],
};

function format(value, unit = '') {
  if (!Number.isFinite(value)) return '—';
  return unit === '%' ? '%' + number.format(value) : [number.format(value), unit].filter(Boolean).join(' ');
}

function time(value, formatter = clock) {
  const date = new Date(value);
  return value && Number.isFinite(date.getTime()) ? formatter.format(date) : '—';
}

function node(tag, text, classes) {
  const el = document.createElement(tag);
  el.textContent = text ?? '';
  if (classes) el.className = classes;
  return el;
}

function routeButton(label, onClick, classes = 'button') {
  const button = node('button', label, classes);
  button.type = 'button';
  button.addEventListener('click', onClick);
  return button;
}

function overviewCopy(part, latest) {
  if (part.id === 'cpu') return format(latest?.cpuTempC, '°C') + ' sıcaklık';
  if (part.id === 'gpu') return format(latest?.gpuTempC, '°C') + ' sıcaklık · ' + format(latest?.gpuVramPct, '%') + ' VRAM';
  if (part.id === 'ram') return format(latest?.ramUsedGb, 'GB') + ' / ' + format(latest?.ramTotalGb, 'GB');
  return 'Oku ' + format(latest?.diskReadMbS, 'MB/s') + ' · Yaz ' + format(latest?.diskWriteMbS, 'MB/s');
}

const sampleTime = (sample) => Number(sample?.timestampMs) || Date.parse(sample?.timestampIso);
const percent = (value) => Number.isFinite(value) ? Math.min(100, Math.max(0, value)) + '%' : '0%';

function makePlot(container, { mini = false, domain = 5 * 60_000, signal } = {}) {
  const canvas = node('canvas', '', 'studio-plot-canvas');
  const caption = node('div', '', 'studio-plot-caption');
  const tip = node('output', '', 'studio-plot-tip');
  const empty = node('div', 'Ölçüm bekleniyor', 'studio-plot-empty');
  let samples = [];
  let series = [];
  let mode = 'temperature';
  let cursor = null;
  let layout;
  const style = getComputedStyle(document.documentElement);
  const grid = style.getPropertyValue('--line').trim();
  const axis = style.getPropertyValue('--muted').trim();
  const crosshair = style.getPropertyValue('--accent').trim();
  canvas.setAttribute('aria-label', 'Donanım zaman serisi grafiği');
  if (!mini) {
    canvas.tabIndex = 0;
    canvas.setAttribute('aria-description', 'Ölçümler arasında gezinmek için sağ ve sol ok tuşlarını kullanın.');
  } else {
    canvas.setAttribute('aria-hidden', 'true');
  }
  tip.hidden = true;
  container.append(canvas, empty, tip);
  if (!mini) container.append(caption);

  function paint() {
    const width = container.clientWidth;
    const height = Math.max(38, container.clientHeight - (mini ? 0 : 24));
    if (!width || signal?.aborted) return;
    const density = Math.min(window.devicePixelRatio || 1, 2);
    const pixelWidth = Math.round(width * density);
    const pixelHeight = Math.round(height * density);
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth;
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight;
    canvas.style.height = height + 'px';

    const ctx = canvas.getContext('2d');
    ctx.setTransform(density, 0, 0, density, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const recentTime = sampleTime(samples.at(-1));
    const end = Number.isFinite(recentTime) ? recentTime : Date.now();
    const start = end - domain;
    const points = samples.filter((sample) => sampleTime(sample) >= start);
    const values = points.flatMap((sample) => series.map(({ key }) => sample[key]).filter(Number.isFinite));
    empty.hidden = values.length > 0;
    caption.textContent = values.length ? time(start) + ' — ' + time(end) : '';
    if (!values.length) {
      layout = null;
      tip.hidden = true;
      return;
    }

    const left = mini ? 2 : 40;
    const top = mini ? 4 : 12;
    const right = width - 7;
    const bottom = height - 8;
    const min = mode === 'temperature' ? Math.min(Math.floor(Math.min(...values) / 10) * 10, 40) : 0;
    const max = mode === 'usage' ? 100 : Math.max(min + 10, Math.ceil(Math.max(...values) / 10) * 10);
    const x = (t) => left + (t - start) / domain * (right - left);
    const y = (v) => bottom - (v - min) / (max - min) * (bottom - top);

    if (!mini) {
      ctx.font = '11px system-ui';
      ctx.textBaseline = 'middle';
      for (let step = 0; step <= 4; step++) {
        const v = min + step / 4 * (max - min);
        ctx.fillStyle = axis;
        ctx.fillText(number.format(v), 3, y(v));
        ctx.beginPath();
        ctx.strokeStyle = grid;
        ctx.moveTo(left, y(v));
        ctx.lineTo(right, y(v));
        ctx.stroke();
      }
    }

    for (const { key, color } of series) {
      const segments = [];
      let segment = [];
      let lastTime;
      for (const sample of points) {
        const t = sampleTime(sample);
        if (!Number.isFinite(sample[key]) || (lastTime != null && t - lastTime > 15_000)) {
          if (segment.length) segments.push(segment);
          segment = [];
        }
        if (Number.isFinite(sample[key])) segment.push([x(t), y(sample[key])]);
        lastTime = t;
      }
      if (segment.length) segments.push(segment);
      const gradient = ctx.createLinearGradient(0, top, 0, bottom);
      gradient.addColorStop(0, color + '33');
      gradient.addColorStop(1, color + '02');
      for (const line of segments) {
        const first = line[0];
        const last = line.at(-1);
        if (line.length === 1) {
          ctx.fillStyle = color;
          ctx.beginPath();
          ctx.arc(first[0], first[1], 2.5, 0, 2 * Math.PI);
          ctx.fill();
          continue;
        }
        const trace = () => {
          ctx.beginPath();
          ctx.moveTo(...first);
          for (const point of line.slice(1)) ctx.lineTo(...point);
        };
        trace();
        ctx.lineTo(last[0], bottom);
        ctx.lineTo(first[0], bottom);
        ctx.closePath();
        ctx.fillStyle = gradient;
        ctx.fill();
        trace();
        ctx.lineWidth = mini ? 1.4 : 2;
        ctx.lineJoin = 'round';
        ctx.strokeStyle = color;
        ctx.stroke();
      }
    }

    layout = { points, x };
    if (!mini && cursor !== null && points[cursor]) {
      const reading = points[cursor];
      const marker = x(sampleTime(reading));
      ctx.beginPath();
      ctx.strokeStyle = crosshair;
      ctx.moveTo(marker, top);
      ctx.lineTo(marker, bottom);
      ctx.stroke();
      tip.textContent = [time(sampleTime(reading)), ...series.map(({ label, key, unit }) =>
        label + ' ' + format(reading[key], unit))].join(' · ');
      tip.hidden = false;
    } else {
      tip.hidden = true;
    }
  }

  if (!mini) {
    canvas.addEventListener('pointermove', (event) => {
      if (!layout?.points.length) return;
      const target = event.clientX - canvas.getBoundingClientRect().left;
      const { points, x } = layout;
      let nearest = 0;
      for (let index = 1; index < points.length; index++) {
        if (Math.abs(x(sampleTime(points[index])) - target) < Math.abs(x(sampleTime(points[nearest])) - target)) nearest = index;
      }
      if (cursor !== nearest) {
        cursor = nearest;
        paint();
      }
    });
    const clearCursor = () => { cursor = null; paint(); };
    canvas.addEventListener('pointerleave', clearCursor);
    canvas.addEventListener('blur', clearCursor);
    canvas.addEventListener('keydown', (event) => {
      const direction = { ArrowLeft: -1, ArrowRight: 1 }[event.key];
      if (!direction || !layout?.points.length) return;
      event.preventDefault();
      cursor = Math.max(0, Math.min(layout.points.length - 1, (cursor ?? layout.points.length - 1) + direction));
      paint();
    });
  }

  const observer = new ResizeObserver(paint);
  observer.observe(container);
  signal?.addEventListener('abort', () => observer.disconnect(), { once: true });
  return {
    update(next, nextSeries, nextMode) {
      samples = next;
      series = nextSeries;
      mode = nextMode;
      paint();
    },
    dispose() { observer.disconnect(); },
  };
}

function chartPanel(root, context, { small = false } = {}) {
  const panel = node('section', '', 'panel studio-chart');
  const header = node('div', '', 'studio-panel-head');
  const titles = node('div');
  titles.append(node('h2', small ? 'Sıcaklık eğilimi' : 'Sensör akışı'),
    node('p', small ? 'Son 5 dakika' : 'Son 15 dakika', 'muted'));
  const chart = node('div', '', small ? 'studio-plot studio-plot-short' : 'studio-plot studio-plot-large');
  const options = node('div', '', 'studio-chart-options');
  const modes = node('div', '', 'studio-mode-controls');
  const seriesOptions = node('div', '', 'studio-series-options');
  const plot = makePlot(chart, { domain: (small ? 5 : 15) * 60_000, signal: context.signal });
  let series = seriesByMode.temperature;
  let mode = 'temperature';
  let last = [];

  const renderOptions = () => {
    seriesOptions.replaceChildren(...seriesByMode[mode].map((item) => {
      const label = node('label', item.label);
      const check = document.createElement('input');
      check.type = 'checkbox';
      check.checked = series.includes(item);
      label.prepend(check, node('span', '', 'studio-series-swatch'));
      label.style.setProperty('--series-color', item.color);
      check.addEventListener('change', () => {
        series = check.checked ? [...series, item] : series.filter((entry) => entry !== item);
        plot.update(last, series, mode);
      });
      return label;
    }));
  };

  if (!small) {
    for (const [id, label] of Object.entries({ temperature: 'Sıcaklık', usage: 'Kullanım', disk: 'Disk aktarımı' })) {
      const button = routeButton(label, () => {
        mode = id;
        series = seriesByMode[id];
        for (const other of modes.children) other.setAttribute('aria-pressed', String(other === button));
        renderOptions();
        plot.update(last, series, mode);
      });
      button.setAttribute('aria-pressed', String(id === mode));
      modes.append(button);
    }
    header.append(titles, modes);
    renderOptions();
  } else {
    header.append(titles);
    for (const item of series) {
      const legend = node('span', item.label, 'studio-series-legend');
      legend.style.setProperty('--series-color', item.color);
      legend.prepend(node('span', '', 'studio-series-swatch'));
      seriesOptions.append(legend);
    }
  }
  options.append(seriesOptions);
  panel.append(header, options, chart);
  root.append(panel);
  return {
    update(samples) { if (last !== samples) { last = samples; plot.update(samples, series, mode); } },
    dispose: plot.dispose,
  };
}

function scorePanel(root, go) {
  const panel = node('section', '', 'panel studio-health');
  panel.innerHTML = `
    <div class="studio-health-copy">
      <span class="eyebrow">Sistem sağlığı</span>
      <h2>Durum hesaplanıyor</h2>
      <p class="muted">Yeni ölçüm bekleniyor.</p>
      <p class="studio-health-observations muted"></p>
    </div>
    <div class="studio-score-ring" role="img" aria-label="Sağlık skoru bekleniyor">
      <div><strong>—</strong><span>/ 100</span></div>
    </div>
    <div class="studio-health-parts"></div>`;
  const ring = panel.querySelector('.studio-score-ring');
  const parts = panel.querySelector('.studio-health-parts');
  const title = panel.querySelector('h2');
  const subtitle = panel.querySelector('.studio-health-copy p');
  const observations = panel.querySelector('.studio-health-observations');
  const stability = { id: 'stability', short: 'Kararlılık' };
  const references = [...components, stability].map((part) => {
    const block = node('div');
    const label = node('span', part.short, 'muted');
    const score = node('strong', '—');
    const meter = node('span', '', 'studio-part-meter');
    const fill = node('i');
    meter.append(fill);
    block.append(label, score, meter);
    parts.append(block);
    return { part, score, fill };
  });
  panel.querySelector('.studio-health-copy').append(routeButton('Asistana sor ↗', () =>
    go('asistan', { question: 'Bilgisayarımda bir sorun var mı?' }), 'button studio-ask'));
  root.append(panel);

  return ({ health, latest, connected }) => {
    const current = connected && latest?.dataStatus === 'CURRENT';
    const score = current ? health?.score : null;
    const text = format(score);
    ring.style.setProperty('--score', percent(score));
    ring.dataset.tone = Number.isFinite(score) ? health.status.toLowerCase() : 'unknown';
    ring.setAttribute('aria-label', Number.isFinite(score) ? 'Sağlık skoru ' + text + ' / 100' : 'Sağlık skoru bekleniyor');
    ring.querySelector('strong').textContent = text;
    title.textContent = connected === null ? 'Ölçümler alınıyor' : connected === false ? 'Bağlantı kesildi' : Number.isFinite(score)
      ? (statusLabels[health.status] ?? 'Sağlık skoru hesaplandı') : latest ? 'Güncel skor bekleniyor' : 'Ölçüm bekleniyor';
    subtitle.textContent = [current ? (workloadLabels[latest.workloadState] ?? 'Yük durumu bekleniyor')
      : latest ? 'Son kayıt' : '', latest ? time(latest.timestampIso, dateTime) : ''].filter(Boolean).join(' · ');
    observations.textContent = Number.isFinite(score) ? [
      Number.isFinite(health.sampleCount) ? format(health.sampleCount) + ' ölçüm / son 15 dk' : '',
      Number.isFinite(health.recentErrorCount) ? format(health.recentErrorCount) + ' donanım olayı' : '',
    ].filter(Boolean).join(' · ') : '';
    for (const entry of references) {
      const reading = current ? health?.components?.[entry.part.id] : null;
      entry.score.textContent = format(reading);
      entry.fill.style.width = percent(reading);
    }
  };
}

function metricCards(root, context) {
  const grid = node('section', '', 'studio-metric-grid');
  grid.setAttribute('aria-label', 'Donanım ölçümleri');
  const cards = components.map((part) => {
    const card = routeButton('', () => context.go('donanim', { component: part.id }), 'panel studio-metric');
    card.style.setProperty('--metric-color', part.color);
    const head = node('div', '', 'studio-metric-head');
    const name = node('span', part.name);
    const chip = node('span', part.short, 'studio-metric-chip');
    head.append(name, chip);
    const reading = node('strong', '—');
    const detail = node('small', 'Ölçüm bekleniyor', 'muted');
    const stage = node('div', '', 'studio-plot studio-plot-mini');
    const plot = makePlot(stage, { mini: true, signal: context.signal });
    card.append(head, reading, stage, detail);
    grid.append(card);
    return { part, reading, detail, plot };
  });
  root.append(grid);
  let last;

  return {
    update(latest, samples) {
      for (const { part, reading, detail, plot } of cards) {
        reading.textContent = format(latest?.[part.key], part.unit);
        detail.textContent = latest ? overviewCopy(part, latest) : 'Ölçüm bekleniyor';
        if (last !== samples) plot.update(samples, [part], 'usage');
      }
      last = samples;
    },
    dispose() { for (const { plot } of cards) plot.dispose(); },
  };
}

function alertsPanel(root, context) {
  const panel = node('section', '', 'panel studio-events');
  const heading = node('div', '', 'studio-panel-head');
  const headingText = node('div');
  const activeCount = node('p', 'Uyarılar alınıyor…', 'muted');
  headingText.append(node('h2', 'Son uyarılar'), activeCount);
  heading.append(headingText, routeButton('Uyarı merkezine git →', () => context.go('uyarilar')));
  const list = node('div', 'Uyarılar alınıyor…', 'studio-events-list');
  panel.append(heading, list);
  root.append(panel);
  let previous;

  return (alerts) => {
    if (!alerts) return;
    const count = (alerts.active ?? []).filter((alert) => alert.severity !== 'INFO' && alert.category !== 'TEST_NOTIFICATION').length;
    activeCount.textContent = count ? count + ' aktif uyarı' : 'Aktif uyarı yok';
    const recent = [...(alerts.active ?? []).map((alert) => ({ alert, active: true })),
      ...(alerts.history ?? []).map((alert) => ({ alert, active: false }))]
      .filter(({ alert }) => alert.category !== 'TEST_NOTIFICATION').slice(0, 4);
    const signature = recent.map(({ alert, active }) => alert.id + ':' + active).join('|');
    if (previous === signature) return;
    previous = signature;
    list.replaceChildren(...recent.map(({ alert, active }) => {
      const button = routeButton('', () => context.go('uyarilar', { id: alert.id }), 'studio-event');
      button.append(node('span', stateLabels[alert.severity] ?? 'Olay', 'studio-event-level'),
        node('strong', explainAlert(alert).title), node('span', (active ? 'Aktif · ' : 'Geçmiş · ') +
          time(alert.detectedAtIso, dateTime), 'muted'));
      button.dataset.severity = alert.severity;
      return button;
    }));
    if (!recent.length) list.append(node('p', 'Kaydedilmiş uyarı yok.', 'muted'));
  };
}

function detailPanel(root, context, pageHeading) {
  const gpu = components.find(part => part.id === 'gpu');
  const fan = { id: 'fan', name: 'Kasa fanı', details: [] };
  const byId = new Map([...components, fan].map(part => [part.id, part]));
  let active = byId.get(context.params.get('component')) ?? gpu;
  const requested = context.params.get('casePart');
  const defaultKey = part => part.id === 'disk' ? 'ssd' : part.id;
  let key = active.id === 'disk' && requested === 'hdd' ? 'hdd' : defaultKey(active);
  let latest, alerts, connected;
  let selectedGpuKey;
  const columns = node('div', '', 'hardware-case-columns');
  const diagram = hardwareCase(context, format, (component, selected) => {
    if (key === selected) return;
    active = byId.get(component);
    key = selected;
    render();
  });
  const area = node('div', '', 'studio-hardware-stack');
  const card = node('section', '', 'panel studio-hardware-card');
  const heading = node('div', '', 'studio-panel-head');
  const name = node('div');
  const kind = node('p', '', 'hardware-detail-kind');
  const model = node('h2');
  name.append(kind, model);
  const askAssistant = routeButton('Asistana sor ↗', () => context.go('asistan',
    { question: active.name + ' şu an ne durumda?' }));
  heading.append(name, askAssistant);
  const adapterSelect = node('select', '', 'hardware-gpu-select');
  adapterSelect.setAttribute('aria-label', 'Kasa görünümündeki ekran kartı');
  adapterSelect.addEventListener('change', () => {
    selectedGpuKey = adapterSelect.value;
    render();
  }, { signal: context.signal });
  const featured = node('dl', '', 'hardware-detail-featured');
  const specs = node('dl', '', 'hardware-detail-specs');
  card.append(heading, adapterSelect, featured, specs);
  pageHeading.append(diagram.status);
  area.append(diagram.notice, card, diagram.cooling);
  columns.append(diagram.figure, area);
  root.append(columns);

  let fieldKey;
  let fields = [];
  function render() {
    const fans = latest?.caseFans ?? [];
    if (active.id === 'fan' && !fans.length) {
      active = gpu;
      key = 'gpu';
    }
    const adapters = latest?.gpuAdapters ?? [];
    const adapter = adapters.find(item => item.adapterKey === selectedGpuKey) ?? adapters[0];
    const primaryGpu = adapter === adapters[0];
    const displayed = adapter ? { ...latest, ...adapter } : latest;
    adapterSelect.hidden = active.id !== 'gpu' || adapters.length < 2;
    if (!adapterSelect.hidden) {
      const names = adapters.map((item, index) => item.gpuName ?? `Ekran kartı ${index + 1}`);
      const options = [...adapterSelect.options];
      if (options.length !== adapters.length || options.some((option, index) =>
        option.value !== adapters[index].adapterKey || option.textContent !== names[index])) {
        adapterSelect.replaceChildren(...adapters.map((item, index) => new Option(names[index], item.adapterKey)));
      }
      adapterSelect.value = adapter.adapterKey;
    }
    askAssistant.hidden = active.id === 'gpu' && !primaryGpu;
    card.dataset.part = active.id;
    kind.textContent = active.name;
    model.textContent = active.id === 'gpu' ? displayed?.gpuName ?? 'Ekran kartı'
      : active.id === 'cpu' ? latest?.cpuModel ?? 'İşlemci'
      : active.id === 'disk' ? 'Depolama ölçümleri' : active.name;
    const useGpuRpm = active.id === 'gpu' && Number.isFinite(displayed?.gpuFanRpm);
    const useCpuPct = active.id === 'cpu' && !Number.isFinite(displayed?.cpuFanRpm) && Number.isFinite(displayed?.cpuFanPct);
    const signature = active.id === 'fan' ? fans.map(item => item.name).join('|')
      : useGpuRpm ? 'gpu-rpm'
      : useCpuPct ? 'cpu-pct'
      : active.id;
    if (signature !== fieldKey) {
      fieldKey = signature;
      featured.replaceChildren();
      specs.replaceChildren();
      const details = active.id === 'fan' ? fans.map((item, index) => [item.name, index, 'RPM']) : active.details;
      fields = details.map(([label, metric, unit], index) => {
        if (useGpuRpm && metric === 'gpuFanPct') {
          metric = 'gpuFanRpm';
          unit = 'RPM';
        }
        if (useCpuPct && metric === 'cpuFanRpm') {
          metric = 'cpuFanPct';
          unit = '%';
        }
        const primary = index < 2;
        const group = node('div');
        if (unit === '°C') group.dataset.metric = 'temperature';
        const reading = node('dd', '—');
        group.append(node('dt', label), reading);
        const meter = primary && (unit === '%' || unit === '°C') ? node('span', '', 'hardware-detail-meter') : null;
        if (meter) {
          meter.setAttribute('aria-hidden', 'true');
          group.append(meter);
        }
        (primary ? featured : specs).append(group);
        return { metric, unit, reading, meter };
      });
      specs.hidden = !specs.childElementCount;
    }
    for (const { metric, unit, reading, meter } of fields) {
      const value = active.id === 'fan' ? fans[metric]?.rpm : displayed?.[metric];
      const missingFan = (metric === 'gpuFanPct' || metric === 'cpuFanRpm') && !Number.isFinite(value);
      reading.textContent = missingFan && displayed
        ? displayed.sensorSource === 'unavailable' ? 'LibreHardwareMonitor bağlantısı yok'
          : 'Fan sensörü ölçüm bildirmiyor'
        : format(value, unit);
      meter?.style.setProperty('--level', Math.max(0, Math.min(100, value ?? 0)) + '%');
    }
    diagram.update(active.id, key, displayed, alerts, connected, primaryGpu);
  }

  return {
    update(snapshot) {
      if (latest?.host !== snapshot.latest?.host) selectedGpuKey = undefined;
      ({ latest, alerts, connected } = snapshot);
      render();
    },
  };
}

export function mount(root, context) {
  const scope = node('div', '', 'studio-overview');
  root.append(scope);
  const { route, go, signal } = context;
  const title = { genel: 'Genel Bakış', canli: 'Canlı İzleme', donanim: 'Kasa görünümü' }[route];
  const header = node('header', '', 'page-heading studio-overview-heading');
  const area = node('div');
  area.append(node('h1', title));
  const state = node('p', 'Donanım ölçümleri alınıyor…', 'muted');
  area.append(state);
  header.append(area);
  if (route === 'genel') header.append(routeButton('Canlı izlemeyi aç →', () => go('canli')));
  if (route === 'canli') header.append(routeButton('Geçmişi incele →', () => go('gecmis')));
  scope.append(header);

  let refreshScore, refreshAlerts, chart, metrics, detail;
  if (route === 'genel') {
    const lead = node('div', '', 'studio-overview-lead');
    scope.append(lead);
    refreshScore = scorePanel(lead, go);
    chart = chartPanel(lead, context, { small: true });
    metrics = metricCards(scope, context);
    refreshAlerts = alertsPanel(scope, context);
  } else if (route === 'canli') {
    chart = chartPanel(scope, context);
    metrics = metricCards(scope, context);
  } else {
    detail = detailPanel(scope, context, header);
  }

  let samples = [];
  let latest;
  let loadedHost;
  let lastTimestamp = 0;
  let disposed = false;
  const windowMs = (route === 'genel' ? 5 : 15) * 60_000;

  function updateCharts() {
    chart?.update(samples);
    metrics?.update(latest, samples);
  }

  const unsubscribe = context.subscribe((snapshot) => {
    if (disposed) return;
    latest = snapshot.latest;
    state.textContent = snapshot.connected === null ? 'Donanım ölçümleri alınıyor…'
      : snapshot.connected === false ? 'Bağlantı kesildi' : !latest ? 'Ölçüm bekleniyor'
      : latest.dataStatus !== 'CURRENT' ? 'Son kayıt · ' + time(latest.timestampIso, dateTime)
        : (workloadLabels[latest.workloadState] ?? 'Güncel telemetri') + ' · ' + time(latest.timestampIso);
    refreshScore?.(snapshot);
    refreshAlerts?.(snapshot.alerts);
    if (detail) {
      detail.update(snapshot);
      return;
    }

    const timestamp = sampleTime(latest);
    const host = latest?.host ?? context.host;
    if (host && loadedHost !== host) {
      loadedHost = host;
      lastTimestamp = 0;
      samples = [];
      context.api('telemetry/history?minutes=' + windowMs / 60_000 + '&limit=1500&host=' + encodeURIComponent(host),
        { signal }).then((history) => {
        if (disposed || signal?.aborted || loadedHost !== host) return;
        const merged = new Map([...history, ...samples].map((entry) => [sampleTime(entry), entry]));
        samples = [...merged].filter(([key]) => key >= (lastTimestamp || Date.now()) - windowMs)
          .sort(([a], [b]) => a - b).map(([, entry]) => entry);
        updateCharts();
      }).catch(() => {
        if (!disposed && !signal?.aborted && loadedHost === host) loadedHost = undefined;
      });
    }
    if (Number.isFinite(timestamp) && timestamp > lastTimestamp) {
      lastTimestamp = timestamp;
      if (latest?.dataStatus === 'CURRENT') samples = [...samples.filter((entry) => sampleTime(entry) > timestamp - windowMs), latest];
    }
    updateCharts();
  });

  return () => {
    disposed = true;
    unsubscribe?.();
    chart?.dispose();
    metrics?.dispose();
  };
}
