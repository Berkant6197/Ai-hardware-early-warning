const fanIcon = '<svg viewBox="0 0 34 34" aria-hidden="true"><path fill="currentColor" d="M16 14c-5-2-7-7-3-10 3-3 9-3 11 0 2 4-5 4-5 10Zm4 2c2-5 7-7 10-3 3 3 3 9 0 11-4 2-4-5-10-5Zm-2 4c5 2 7 7 3 10-3 3-9 3-11 0-2-4 5-4 5-10Zm-4-2c-2 5-7 7-10 3-3-3-3-9 0-11 4-2 4 5 10 5Z"/><circle cx="17" cy="17" r="3" fill="currentColor"/></svg>';
const thermometer = '<svg class="hardware-thermometer" viewBox="0 0 32 36" aria-hidden="true"><path d="M12 22V7a4 4 0 0 1 8 0v15a7 7 0 1 1-8 0Z" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="14" y="6" width="4" height="21" rx="2" class="hardware-mercury"/><circle cx="16" cy="28" r="4" fill="currentColor"/></svg>';
const componentIcons = {
  fan: fanIcon,
  cpu: 'M7 7h10v10H7z M4 9h3m-3 6h3m10-6h3m-3 6h3M9 4v3m6-3v3m-6 10v3m6-3v3',
  gpu: 'M3 7h18v10H3z M10 12a2 2 0 1 0-4 0 2 2 0 1 0 4 0m8 0a2 2 0 1 0-4 0 2 2 0 1 0 4 0',
  ram: 'M3 8h18v7H3zM7 10v3m5-3v3m5-3v3m-11 2v2m12-2v2',
  disk: 'M4 6h16v12H4zM7 14h5m4 0h1',
};
const conditionIcons = {
  idle: 'M5 12l4 4L19 6',
  load: 'M2 12h5l3-7 4 14 3-7h5',
  warning: 'M12 3 2.6 20h18.8L12 3Zm0 6v5m0 2.7v.3',
  critical: 'M8 3h8l5 5v8l-5 5H8l-5-5V8L8 3Zm4 5v5m0 3v.4',
};
const lineIcon = path => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="' + path + '"/></svg>';
const thermalCategories = new Set(['THERMAL_THROTTLING', 'GPU_FAN_FAILURE']);
const conditions = [
  ['idle', 'Boşta'], ['load', 'Yük altında'], ['warning', 'Isınma uyarısı'], ['critical', 'Kritik'],
];
const pointData = [
  ['fan', 'fan', 'Kasa fanı', '17%', '26%', '8cqw'],
  ['cpu', 'cpu', 'İşlemci', '17%', '35%', '22cqw'],
  ['gpu', 'gpu', 'Ekran kartı', '17%', '64%', '12cqw'],
  ['ram', 'ram', 'Bellek', '81%', '34%', '13cqw'],
  ['disk', 'ssd', 'SSD', '81%', '80%', '12cqw'],
  ['disk', 'hdd', 'HDD yuvası', '17%', '82%', '14cqw'],
];

export function hardwareCase(context, format, onSelect) {
  const figure = document.createElement('figure');
  figure.className = 'panel hardware-case';
  figure.innerHTML = `
    <header class="hardware-case-head"><h2>Kasa içi</h2><span>Ölçümleri görmek için bileşen seç</span></header>
    <div class="hardware-case-scene">
      <div class="hardware-case-map">
        <img src="/grafit-kasa-idle.webp" width="972" height="900" alt="Grafit bilgisayar kasasının içi">
        <svg class="hardware-cpu-traces" viewBox="0 0 972 900" aria-hidden="true">
          <g><path d="M447 266h30l23-23h34"/><path d="M447 294h43l18-17h29"/>
            <path d="M447 323h36l22 24h32"/><path d="M447 352h28l28 29h34"/></g>
          <g class="hardware-cpu-pulses"><path pathLength="100" d="M447 266h30l23-23h34"/>
            <path pathLength="100" d="M447 294h43l18-17h29"/><path pathLength="100" d="M447 323h36l22 24h32"/>
            <path pathLength="100" d="M447 352h28l28 29h34"/></g>
        </svg>
        <span class="hardware-cpu-stamp" hidden><span></span><strong></strong></span>
        <span class="hardware-case-fan" data-fan="case" style="--x:11.5%;--y:30.85%;--width:8.4%">${fanIcon}</span>
        <span class="hardware-case-fan" data-fan="gpu" style="--x:33.8%;--y:64.65%;--width:6.5%">${fanIcon}</span>
        <span class="hardware-case-fan" data-fan="gpu" style="--x:56.55%;--y:64.65%;--width:6.5%">${fanIcon}</span>
      </div>
    </div>
    <figcaption><strong></strong><span>Şematik yerleşim</span></figcaption>`;

  const scene = figure.querySelector('.hardware-case-scene');
  const image = scene.querySelector('img');
  const cpuStamp = scene.querySelector('.hardware-cpu-stamp');
  const cpuFamily = cpuStamp.querySelector('span');
  const cpuNumber = cpuStamp.querySelector('strong');
  const caption = figure.querySelector('figcaption strong');
  const buttons = document.createElement('div');
  buttons.className = 'hardware-case-points';
  const points = pointData.map(([component, key, label, x, y, reach]) => {
    const button = document.createElement('button');
    const mark = document.createElement('i');
    const value = document.createElement('small');
    mark.setAttribute('aria-hidden', 'true');
    button.type = 'button';
    button.className = 'hardware-case-point';
    button.dataset.part = key;
    button.style.setProperty('--x', x);
    button.style.setProperty('--y', y);
    button.style.setProperty('--reach', reach);
    button.innerHTML = component === 'fan' ? fanIcon : lineIcon(componentIcons[component]);
    button.append(label, value, mark);
    button.addEventListener('click', () => onSelect(component, key), { signal: context.signal });
    buttons.append(button);
    return { key, label, value, button };
  });
  scene.append(buttons);

  const status = document.createElement('ul');
  status.className = 'hardware-case-status';
  status.setAttribute('aria-label', 'Donanım durumu');
  for (const [key, label] of conditions) {
    const item = document.createElement('li');
    item.dataset.condition = key;
    item.innerHTML = lineIcon(conditionIcons[key]);
    item.append(label);
    status.append(item);
  }

  const cooling = document.createElement('section');
  cooling.className = 'panel hardware-cooling';
  cooling.innerHTML = `
    <header class="hardware-cooling-head"><h2>Soğutma ve ısı</h2><span class="status-pill"></span></header>
    <div class="hardware-cooling-values">
      <div data-kind="fan"><span class="hardware-cooling-icon">${fanIcon}</span><span data-label></span><strong data-reading="fan"></strong></div>
      <div data-kind="temp"><span class="hardware-cooling-icon">${thermometer}</span><span data-label></span><strong data-reading="temp"></strong></div>
    </div>`;
  const badge = cooling.querySelector('.status-pill');
  const fanTile = cooling.querySelector('[data-kind="fan"]');
  const tempTile = cooling.querySelector('[data-kind="temp"]');
  const notice = document.createElement('section');
  notice.className = 'panel hardware-thermal-alert';
  notice.hidden = true;
  notice.setAttribute('role', 'status');
  notice.innerHTML = '<h2>Isınma uyarısı</h2><p></p><small></small>';
  const alertText = notice.querySelector('p');
  const alertTemperature = notice.querySelector('small');

  function setText(element, text) {
    if (element.textContent !== text) element.textContent = text;
  }

  const visible = new Map([[figure, false], [cooling, false]]);
  function coupleMotion() {
    for (const [section, inView] of visible) section.dataset.paused = document.hidden || !inView;
  }
  const observer = new IntersectionObserver(entries => {
    for (const entry of entries) visible.set(entry.target, entry.isIntersecting);
    coupleMotion();
  });
  observer.observe(figure);
  observer.observe(cooling);
  context.signal.addEventListener('abort', () => observer.disconnect(), { once: true });
  document.addEventListener('visibilitychange', coupleMotion, { signal: context.signal });
  coupleMotion();

  function setFan(section, name, value, current) {
    const spinning = current && value > 0;
    section.dataset[name + 'Spinning'] = spinning;
    const period = spinning ? (2600 - Math.min(100, value) * 21) + 'ms' : '0ms';
    section.style.setProperty('--' + name + '-period', period);
  }

  function setTile(tile, label, value, unit) {
    tile.hidden = !Number.isFinite(value);
    setText(tile.querySelector('[data-label]'), label);
    setText(tile.querySelector('[data-reading]'), format(value, unit));
  }

  function update(component, key, latest, alerts, connected, primaryGpu) {
    const current = connected === true && latest?.dataStatus === 'CURRENT';
    const thermal = current
      ? alerts?.active?.filter(alert => thermalCategories.has(alert.category)) ?? [] : [];
    const thermalAlert = thermal.find(alert => alert.severity === 'CRITICAL') ?? thermal.find(alert => alert.severity === 'WARNING');
    const alert = primaryGpu ? thermalAlert : null;
    const activeAlerts = current
      ? alerts?.active?.filter(item => item.category !== 'TEST_NOTIFICATION' && item.component !== 'DISK') ?? [] : [];
    const gpuTone = alert?.severity === 'CRITICAL' ? 'critical' : alert ? 'warning' : 'neutral';
    const isLoaded = latest?.workloadState === 'UNDER_LOAD' || (latest?.gpuLoadPct ?? 0) >= 50;
    const condition = !current ? '' : activeAlerts.some(item => item.severity === 'CRITICAL') ? 'critical'
      : thermalAlert ? 'warning' : isLoaded ? 'load' : 'idle';
    status.parentElement.parentElement.dataset.hardwareCondition = condition;
    for (const item of status.children) {
      if (item.dataset.condition === condition) item.setAttribute('aria-current', 'true');
      else item.removeAttribute('aria-current');
    }
    const asset = gpuTone === 'critical' ? '/grafit-kasa-critical.webp' : '/grafit-kasa-idle.webp';
    if (image.getAttribute('src') !== asset) image.src = asset;
    figure.dataset.tone = notice.dataset.tone = gpuTone;
    const cpuModel = latest?.cpuModel ?? '';
    const chip = cpuModel.match(/\b(Ryzen\s+\d|Core(?:\s+Ultra)?\s+i?\d)[ -]+([\w-]+)/i);
    cpuStamp.hidden = !cpuModel;
    cpuStamp.title = cpuModel;
    setText(cpuFamily, chip?.[1] ?? 'CPU');
    setText(cpuNumber, chip?.[2] ?? cpuModel);
    figure.dataset.cpuActive = current && Number.isFinite(latest?.cpuUsagePct);
    figure.style.setProperty('--cpu-period', (2900 - Math.min(100, Math.max(0, latest?.cpuUsagePct ?? 0)) * 18) + 'ms');
    setText(alertText, alert?.title ?? '');
    setText(alertTemperature, Number.isFinite(latest?.gpuTempC) ? 'GPU sıcaklığı · ' + format(latest.gpuTempC, '°C') : '');
    notice.hidden = !alert;

    const caseRpm = latest?.caseFans?.[0]?.rpm;
    const gpuFanPct = latest?.gpuFanPct;
    const gpuFanRpm = latest?.gpuFanRpm;
    const hasGpuFanRpm = Number.isFinite(gpuFanRpm);
    const gpuFanValue = hasGpuFanRpm ? gpuFanRpm : gpuFanPct;
    const gpuFanMotion = hasGpuFanRpm ? gpuFanRpm / 25 : gpuFanPct;
    const readings = {
      fan: [caseRpm, 'RPM'], cpu: [latest?.cpuTempC, '°C'], gpu: [latest?.gpuTempC, '°C'],
      ram: [latest?.ramUsagePct, '%'],
    };
    for (const point of points) {
      if (point.key === 'fan') point.button.hidden = !Number.isFinite(caseRpm);
      point.button.setAttribute('aria-pressed', String(point.key === key));
      setText(point.value, readings[point.key] && Number.isFinite(readings[point.key][0])
        ? format(...readings[point.key]) : '');
    }
    setText(caption, (points.find(point => point.key === key)?.label ?? '') + ' seçili');
    figure.dataset.selection = key;

    const cpu = component === 'cpu';
    const gpu = component === 'gpu';
    const hasCpuFanRpm = Number.isFinite(latest?.cpuFanRpm);
    const cpuFanValue = hasCpuFanRpm ? latest?.cpuFanRpm : latest?.cpuFanPct;
    const cpuFanMotion = hasCpuFanRpm ? latest?.cpuFanRpm / 25 : latest?.cpuFanPct;
    const fan = cpu ? cpuFanValue : gpu ? gpuFanValue : component === 'fan' ? caseRpm : null;
    const temperature = cpu ? latest?.cpuTempC : gpu ? latest?.gpuTempC : null;
    const fanUnit = (gpu && !hasGpuFanRpm) || (cpu && !hasCpuFanRpm) ? '%' : 'RPM';
    setTile(fanTile, cpu ? 'İşlemci fanı' : gpu ? 'GPU fanı' : 'Kasa fanı', fan, fanUnit);
    setTile(tempTile, cpu ? 'İşlemci sıcaklığı' : 'GPU sıcaklığı', temperature, '°C');
    cooling.hidden = fanTile.hidden && tempTile.hidden;
    cooling.dataset.tone = badge.dataset.tone = gpu ? gpuTone : 'neutral';
    setText(badge, !current ? 'Son kayıt' : gpuTone === 'critical' ? 'Kritik'
      : gpuTone === 'warning' ? 'Isınma uyarısı' : 'Canlı');
    cooling.style.setProperty('--mercury', String(Math.max(0, Math.min(1, (temperature ?? 0) / 100))));
    setFan(figure, 'gpu', gpuFanMotion, current);
    setFan(figure, 'case', caseRpm / 25, current);
    setFan(cooling, 'panel', gpu ? gpuFanMotion : cpu ? cpuFanMotion : fan / 25, current);
  }

  return { figure, status, notice, cooling, update };
}
