const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
require('reflect-metadata');
const { ValidationPipe } = require('@nestjs/common');
const { ConfigService } = require('@nestjs/config');
const { NestFactory } = require('@nestjs/core');
const { SchedulerRegistry } = require('@nestjs/schedule');
const { DataSource } = require('typeorm');
const { AppModule } = require('../dist/app.module');
const { TelemetryService } = require('../dist/telemetry/telemetry.service');
const { TelemetryGateway } = require('../dist/telemetry/telemetry.gateway');
const { TelemetrySummary } = require('../dist/telemetry/entities/telemetry-summary.entity');
const { TelemetrySnapshot } = require('../dist/telemetry/entities/telemetry-snapshot.entity');
const { AnomalyAlert } = require('../dist/analysis/entities/anomaly-alert.entity');
const { sustainedProcessMemoryGrowth } = require('../dist/analysis/memory-trend');
const { compareCooling, summarizeCooling } = require('../dist/analysis/cooling-profile');
const { personalProfile } = require('../dist/analysis/personal-profile');
const { Outcome } = require('../dist/telemetry/entities/diagnostic.entity');

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

test('telemetry, workload detection and reporting', async (t) => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tez-telemetry-test-'));
  process.env.DB_TYPE = 'sqlite';
  process.env.SQLITE_PATH = path.join(directory, 'telemetry.sqlite');
  process.env.LLM_PROVIDER = 'rag-local';
  t.after(() => fs.rm(directory, { recursive: true, force: true }));

  const app = await NestFactory.create(AppModule, { logger: false, abortOnError: false });
  t.after(() => app.close());
  app.useGlobalPipes(new ValidationPipe({ transform: true }));
  await app.listen(0, '127.0.0.1');
  for (const job of app.get(SchedulerRegistry).getCronJobs().values()) job.stop();
  const url = await app.getUrl();
  async function request(route, method = 'GET', body, expectedStatus) {
    const response = await fetch(`${url}/api/${route}`, {
      method,
      headers: body && { 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body),
      signal: AbortSignal.timeout(10 * SECOND),
    });
    const data = await response.json();
    if (expectedStatus) assert.equal(response.status, expectedStatus, JSON.stringify(data));
    else assert.ok(response.ok, JSON.stringify(data));
    return data;
  }

  function measure(host, timestamp, readings = {}) {
    const { cpu = 10, ram = 40, disk = 2, diskUsage = 0, load = 10, temp = 50, fan = 30, fanRpm, vram = 30,
      errors = [], noGpu = false, swap = 0, cpuTemp = null } = readings;
    return request('telemetry', 'POST', {
      timestamp: typeof timestamp === 'number' ? new Date(timestamp).toISOString() : timestamp,
      host_profile: { hostname: host },
      cpu: { usage_percent: cpu },
      ram: { usage_percent: ram, swap_percent: swap },
      disk: { partitions: [{ usage_percent: diskUsage }], io_stats: { read_mb_s: disk, write_mb_s: 0 } },
      gpu: noGpu ? [] : [{
        name: 'Test GPU', load_percent: load, temperature_c: temp, fan_speed_percent: fan, fan_speed_rpm: fanRpm,
        vram_usage_percent: vram, clock_graphics_mhz: 1_500,
      }],
      hardware_errors: errors,
      sensors: { cpu_temp_c: cpuTemp, ram_temp_c: readings.ramTemp },
    }, timestamp === 'invalid' ? 400 : undefined);
  }
  const alerts = (host) => request(`analysis/alerts?host=${host}`);

  await t.test('test notifications appear in the panel without affecting hardware assessments', async () => {
    const host = 'notification-test';
    await measure(host, Date.now() - 30 * SECOND);
    const before = await request(`analysis/health-score?host=${host}`);
    const alert = await request('analysis/alerts/test', 'POST');
    assert.equal(alert.category, 'TEST_NOTIFICATION');
    const groups = await request(`analysis/alerts/groups?host=${host}`);
    assert.ok(groups.active.some((entry) => entry.id === alert.id));
    const after = await request(`analysis/health-score?host=${host}`);
    assert.equal(after.score, before.score);
    assert.equal(after.activeAlertCount, 0);
    const summary = await request(`telemetry/summarize?host=${host}&window=1m`, 'POST');
    assert.equal(summary.warningCount, 0);
  });

  await t.test('groups active and historical alerts and shows RAM at the detection time', async () => {
    const now = Date.now() - 10 * SECOND;
    const host = 'alert-panel';
    const source = app.get(DataSource);
    const repo = source.getRepository(AnomalyAlert);
    await request('telemetry', 'POST', {
      timestamp: new Date(now).toISOString(), host_profile: { hostname: host },
      cpu: { usage_percent: 34 }, ram: { usage_percent: 97, used_gb: 15.52, total_gb: 16 },
      disk: {}, top_processes: [
        { pid: 23, name: 'browser.exe', memory_percent: 14 },
        { pid: 41, name: 'Photos.exe', memory_percent: 62.5 },
      ],
    });
    await measure(host, now + 500, { ram: 49 });
    const base = {
      host, category: 'RAM_LEAK', severity: 'WARNING', component: 'RAM', title: 'RAM fixture',
      description: 'RAM fixture', confidence: 0.8, metricsJson: '{}', acknowledged: 0,
    };
    const alertAt = (time, overrides = {}) => repo.save({
      ...base, detectedAtMs: time, detectedAtIso: new Date(time).toISOString(), ...overrides,
    });
    const active = await alertAt(now);
    const old = await alertAt(now - 16 * MINUTE);
    const acknowledged = await alertAt(now - SECOND, { acknowledged: 1 });
    await alertAt(now, { severity: 'INFO' });
    const groups = await request(`analysis/alerts/groups?host=${host}`);
    assert.deepEqual(groups.active.map((alert) => alert.id), [active.id]);
    assert.deepEqual(groups.history.map((alert) => alert.id), [acknowledged.id, old.id]);
    const details = await request(`telemetry/alert-context/${active.id}`);
    assert.equal(details.memory.usagePct, 97);
    assert.deepEqual(details.memory.processes[0], {
      pid: 41, name: 'Photos.exe', memoryPct: 62.5, estimatedGb: 10,
    });
    assert.equal((await request(`telemetry/alert-context/${old.id}`)).memory, null);
    const question = 'Bellek (RAM) kullanımı hakkında kaydedilen uyarıları ve ölçümleri açıkla.';
    for (const alertId of [active.id, undefined]) {
      const chat = await request('assistant/chat', 'POST', { host, question, alertId });
      assert.match(chat.answer, /Uyarı anında RAM kullanımı %97/);
      assert.match(chat.answer, /Photos.exe/);
      assert.match(chat.answer, /Son ölçümde RAM kullanımı %49/);
      assert.match(chat.answer, /Görev Yöneticisi/);
      assert.doesNotMatch(chat.answer, /Haftalık özeti/);
    }
    const missing = await request('assistant/chat', 'POST', { host: 'another-host', question, alertId: active.id });
    assert.match(missing.answer, /bulunamadı/);
    assert.doesNotMatch(missing.answer, /Photos.exe/);
    const askLocal = question => request('assistant/chat', 'POST', { host, question, provider: 'rag-local' });
    assert.match((await askLocal('Bilgisayarım neden yavaş?')).answer, /Görev Yöneticisi/);
    assert.match((await askLocal('İşlemci nedir?')).answer, /komutlarını çalıştırır/);
    assert.match((await askLocal('Son 7 gün RAM nasıldı?')).answer, /en yüksek %97/);
  });

  await t.test('passes CPU temperature through reports, chat and daily history', async () => {
    const stamp = Date.now() - SECOND;
    await measure('cpu-context', stamp, { cpuTemp: 61.7 });
    const summary = await request('telemetry/summarize?host=cpu-context&window=1d', 'POST');
    assert.equal(summary.cpuTempMax, 61.7);
    const report = await request('assistant/report', 'POST', { host: 'cpu-context', period: '7d' });
    assert.match(report.executiveSummary, /CPU sıcaklığı 61\.7°C/);
    assert.equal(report.weeklySummary.cpuTempMax, 61.7);
    const chat = await request('assistant/chat', 'POST', { host: 'cpu-context', question: 'CPU sıcaklığı?' });
    assert.match(chat.answer, /61\.7°C/);
  });

  await t.test('exposes both GPU adapters and RPM in the current and live readings', async (t) => {
    const calls = t.mock.method(app.get(TelemetryGateway), 'emitTelemetryUpdate');
    const host = 'mixed-gpu';
    await request('telemetry', 'POST', {
      timestamp: new Date(Date.now() - 10 * SECOND).toISOString(), host_profile: { hostname: host },
      cpu: { usage_percent: 10 }, ram: { usage_percent: 30 },
      disk: {},
      gpu: [
        { id: 0, name: 'NVIDIA GeForce', temperature_c: 44, fan_speed_percent: 25 },
        { id: -1, name: 'AMD Radeon', temperature_c: 61.5, fan_speed_rpm: 1250 },
      ],
    });
    const latest = await request(`telemetry/latest?host=${host}`);
    assert.equal(latest.gpuTempC, 44);
    assert.equal(latest.gpuFanPct, 25);
    assert.deepEqual(latest.gpuAdapters.map((gpu) => [
      gpu.adapterKey, gpu.gpuName, gpu.gpuTempC, gpu.gpuFanPct, gpu.gpuFanRpm,
    ]), [
      ['0', 'NVIDIA GeForce', 44, 25, null],
      ['-1', 'AMD Radeon', 61.5, null, 1250],
    ]);
    assert.equal(calls.mock.callCount(), 1);
    assert.deepEqual(calls.mock.calls[0].arguments[0].gpuAdapters, latest.gpuAdapters);
  });

  await t.test('archives late samples without emitting a live update or an alert', async (t) => {
    const calls = t.mock.method(app.get(TelemetryGateway), 'emitTelemetryUpdate');
    const now = Date.now() - SECOND;
    const first = await measure('ordering', now, { cpu: 19 });
    const late = await measure('ordering', now - 10 * SECOND, { cpu: 99, temp: 92 });
    assert.equal(first.live, true);
    assert.equal(late.live, false);
    assert.equal(late.detectedAlerts, 0);
    assert.equal(calls.mock.callCount(), 1);
    assert.equal((await request('telemetry/latest?host=ordering')).id, first.id);
    assert.equal((await request('analysis/evaluate?host=ordering', 'POST')).snapshotId, first.id);
    const history = await request('telemetry/history?host=ordering');
    assert.deepEqual(history.map((sample) => sample.id), [late.id, first.id]);
    await measure('ordering', 'invalid');
  });

  await t.test('keeps devices separate in defaults, schedules and old summaries', async (t) => {
    const now = Date.now() - SECOND;
    await measure('desktop', now - 100, { cpu: 20 });
    await measure('laptop', now, { cpu: 80 });
    const summary = await request('telemetry/summarize', 'POST');
    assert.equal(summary.host, 'laptop');
    assert.equal(summary.cpuAvg, 80);
    assert.equal((await request('analysis/health-score')).sampleCount, 1);
    assert.deepEqual((await request('telemetry/history')).map((sample) => sample.host), ['laptop']);

    const summaryRepo = app.get(DataSource).getRepository(TelemetrySummary);
    const { id, ...legacy } = summary;
    await summaryRepo.insert({ ...legacy, deviceWindowKey: null, cpuAvg: 50 });
    const compatible = await request('telemetry/summaries?host=laptop');
    assert.deepEqual(compatible.map((item) => item.id), [id]);

    const hour = Math.floor(Date.now() / HOUR) * HOUR;
    await measure('scheduled-a', hour - 10 * SECOND, { cpu: 20 });
    await measure('scheduled-b', hour - 9 * SECOND, { cpu: 80 });
    const clock = t.mock.method(Date, 'now', () => hour);
    try {
      const service = app.get(TelemetryService);
      await service.handleScheduledSummarization();
      await service.handleScheduledSummarization();
    } finally {
      clock.mock.restore();
    }
    for (const [host, cpu] of [['scheduled-a', 20], ['scheduled-b', 80]]) {
      for (const window of ['1m', '1w']) {
        const summaries = await request(`telemetry/summaries?host=${host}&window=${window}`);
        assert.equal(summaries.length, 1);
        assert.equal(summaries[0].cpuAvg, cpu);
      }
    }
  });

  await t.test('reports stale or missing data without assigning a healthy score', async () => {
    await measure('stale', Date.now() - 2 * HOUR, { temp: 93 });
    assert.equal((await request('telemetry/latest?host=stale')).dataStatus, 'STALE');
    for (const [host, status] of [['stale', 'STALE'], ['empty', 'NO_DATA']]) {
      const health = await request(`analysis/health-score?host=${host}`);
      assert.equal(health.status, status);
      assert.equal(health.score, null);
      const report = await request('assistant/report', 'POST', { host, provider: 'rag-local' });
      assert.equal(report.riskLevel, 'UNKNOWN');
      assert.equal(report.healthScore, null);
    }
  });

  await t.test('accepts simultaneous samples for different devices', async () => {
    const now = Date.now() - SECOND;
    const hosts = Array.from({ length: 6 }, (_, index) => `concurrent-${index}`);
    await Promise.all(hosts.map((host, index) => measure(host, now, { cpu: index })));
    const latest = await Promise.all(hosts.map((host) => request(`telemetry/latest?host=${host}`)));
    assert.deepEqual(latest.map((sample) => sample.cpuUsagePct), [0, 1, 2, 3, 4, 5]);
  });

  await t.test('deduplicates concurrent event delivery within one device', async () => {
    const host = 'concurrent-event';
    const now = Date.now() - SECOND;
    const event = {
      record_number: 123, event_id: 18, source: 'WHEA-Logger', event_type: 'Error',
      time: new Date(now).toISOString(), message: 'Synthetic concurrent event',
    };
    const results = await Promise.all([
      measure(host, now, { errors: [event] }),
      measure(host, now, { errors: [event] }),
    ]);
    assert.equal(results.reduce((sum, result) => sum + result.hardwareErrorsStored, 0), 1);
    assert.deepEqual((await alerts(host)).map((alert) => alert.category), ['WHEA_HARDWARE_ERROR']);
    const reused = { ...event, time: new Date(now + 1).toISOString() };
    assert.equal((await measure(host, now + 1, { errors: [reused] })).hardwareErrorsStored, 1);
  });

  await t.test('archives a historical error without raising current risk', async () => {
    const host = 'historical-event';
    const now = Date.now() - SECOND;
    const event = {
      record_number: 21, event_id: 18, source: 'WHEA-Logger', event_type: 'Error',
      time: new Date(now - 2 * HOUR).toISOString(), message: 'Synthetic old event',
    };
    const result = await measure(host, now, { errors: [event] });
    assert.equal(result.hardwareErrorsStored, 1);
    assert.equal(result.detectedAlerts, 0);
    const report = await request('assistant/report', 'POST', { host, period: '7d', provider: 'rag-local' });
    assert.equal(report.riskLevel, 'LOW');
    assert.equal(report.weeklySummary.errorCount, 1);
    assert.equal(report.healthSnapshot.recentErrorCount, 0);
  });

  await t.test('treats workload shifts and brief bursts as transitions', async () => {
    const host = 'normal-transitions';
    const start = Date.now() - 50 * SECOND;
    for (let i = 0; i < 10; i++) {
      await measure(host, start + i * 2 * SECOND, { cpu: 70 + i % 3, ram: 65, load: 95, temp: 68 });
    }
    const closed = await measure(host, start + 20 * SECOND, { cpu: 6, ram: 47, load: 3, temp: 65 });
    assert.equal(closed.workloadState, 'TRANSITION');
    for (let i = 11; i < 16; i++) {
      await measure(host, start + i * 2 * SECOND, { cpu: 6, ram: 47, load: 3, temp: 60 - i / 10 });
    }
    assert.equal((await request(`telemetry/latest?host=${host}`)).workloadState, 'IDLE');
    await measure(host, start + 32 * SECOND, { cpu: 96, ram: 94, disk: 600, load: 94, vram: 96, temp: 65 });
    await measure(host, start + 34 * SECOND, { cpu: 6, ram: 47, load: 3, temp: 58 });
    for (let i = 18; i < 24; i++) {
      await measure(host, start + i * 2 * SECOND, { cpu: 94, ram: 55, load: 3, temp: 58 });
    }
    assert.equal((await request(`telemetry/latest?host=${host}`)).workloadState, 'UNDER_LOAD');
    assert.deepEqual(await alerts(host), []);
  });

  await t.test('ignores short GPU temperature spikes and preserves direct hardware warnings', async () => {
    const host = 'persistent';
    const start = Date.now() - 65 * SECOND;
    for (let i = 0; i < 10; i++) {
      await measure(host, start + i * 2 * SECOND, { cpu: 72, load: 95, temp: 60 });
    }
    for (let i = 10; i < 13; i++) {
      await measure(host, start + i * 2 * SECOND, { cpu: 72, load: 95, temp: 71 });
    }
    for (let i = 13; i < 21; i++) {
      await measure(host, start + i * 2 * SECOND, { cpu: 72, load: 95, temp: 83 });
    }
    assert.deepEqual(await alerts(host), []);

    const tempTime = start + 42 * SECOND;
    const event = {
      record_number: 20, event_id: 18, source: 'WHEA-Logger', event_type: 'Error',
      time: new Date(tempTime).toISOString(), message: 'Synthetic test event',
    };
    const hot = await measure(host, tempTime, { cpu: 3, load: 4, temp: 90, errors: [event] });
    assert.equal(hot.workloadState, 'TRANSITION');
    const currentAlerts = await alerts(host);
    const categories = currentAlerts.map((alert) => alert.category);
    assert.ok(currentAlerts.some((alert) => alert.category === 'THERMAL_THROTTLING' && alert.severity === 'CRITICAL'));
    assert.ok(categories.includes('WHEA_HARDWARE_ERROR'));
    const repeated = await measure(host, tempTime + 2 * SECOND, { errors: [event] });
    assert.equal(repeated.hardwareErrorsStored, 0);
  });

  await t.test('warns after sustained GPU heat or a sustained rise under load', async () => {
    const start = Date.now() - 55 * SECOND;
    for (let i = 0; i <= 30; i++) {
      await measure('gpu-hot-plateau', start + i * SECOND, { cpu: 70, load: 80, temp: 83 });
      if (i === 29) assert.deepEqual(await alerts('gpu-hot-plateau'), []);
    }
    assert.ok((await alerts('gpu-hot-plateau')).some((alert) =>
      alert.category === 'THERMAL_THROTTLING' && alert.severity === 'WARNING'));

    for (let i = 0; i <= 10; i++) {
      await measure('gpu-hot-trend', start + i * 2 * SECOND, { cpu: 70, load: 80, temp: 78 + i * 0.15 });
      if (i === 9) assert.deepEqual(await alerts('gpu-hot-trend'), []);
    }
    assert.ok((await alerts('gpu-hot-trend')).some((alert) =>
      alert.category === 'THERMAL_THROTTLING' && alert.severity === 'WARNING'));
  });

  await t.test('records sustained CPU load once and keeps short deviations available for analysis', async () => {
    const start = Date.now() - 55 * SECOND;
    for (let i = 0; i < 20; i++) {
      await measure('cpu-spike', start + i * SECOND, { cpu: i < 17 ? 47 : 61 });
    }
    assert.deepEqual((await alerts('cpu-spike')).map(a => a.category), ['MULTIVARIATE_ZSCORE']);
    for (let i = 0; i <= 50; i++) {
      await measure('cpu-high', start + i * SECOND, { cpu: i === 10 ? 79 : 80 });
      if (i === 40) assert.deepEqual(await alerts('cpu-high'), []);
    }
    const high = await alerts('cpu-high');
    assert.deepEqual(high.map(a => a.category), ['CPU_SATURATION']);
    assert.equal(high[0].metrics.durationMs, 30 * SECOND);
    assert.equal(high[0].severity, 'INFO');
  });

  await t.test('requires sustained process growth and rejects a loading plateau', async () => {
    const samples = Array.from({ length: 300 }, (_, index) => ({
      timestampMs: index * 2 * SECOND,
      ramUsagePct: 70 + index / 30,
      rawPayloadJson: JSON.stringify({ top_processes: [
        { pid: 42, name: 'test-worker', memory_percent: 20 + index / 30 },
      ] }),
    }));
    assert.equal(sustainedProcessMemoryGrowth(samples.slice(0, 150)), null);
    assert.equal(sustainedProcessMemoryGrowth(samples).observationMinutes, 10);
    const processPlateau = samples.map((sample, i) => ({
      ...sample, rawPayloadJson: samples[Math.min(i, 149)].rawPayloadJson,
    }));
    assert.equal(sustainedProcessMemoryGrowth(processPlateau), null);
    const withStartTime = (ageAtFirstSample) => samples.map((sample) => {
      const startedAtMs = Date.UTC(2026, 0, 1);
      const raw = JSON.parse(sample.rawPayloadJson);
      raw.top_processes[0].started_at_ms = startedAtMs;
      return { ...sample, timestampMs: startedAtMs + ageAtFirstSample + sample.timestampMs,
        rawPayloadJson: JSON.stringify(raw) };
    });
    assert.equal(sustainedProcessMemoryGrowth(withStartTime(0)), null);
    assert.equal(sustainedProcessMemoryGrowth(withStartTime(180 * SECOND)), null);
    assert.equal(sustainedProcessMemoryGrowth(withStartTime(310 * SECOND)).processName, 'test-worker');
    const plateau = samples.map((sample, index) => ({
      ...sample, ramUsagePct: index < 30 ? 60 + index / 2 : 80,
    }));
    assert.equal(sustainedProcessMemoryGrowth(plateau), null);
    assert.equal(sustainedProcessMemoryGrowth(samples.slice(-20)), null);
    assert.equal(sustainedProcessMemoryGrowth(samples.map((sample) => ({
      ...sample, rawPayloadJson: '{}',
    }))), null);
  });

  await t.test('detects long memory growth through the analysis API and preserves saturation detection', async () => {
    const start = Date.now() - 660 * SECOND;
    for (let index = 0; index < 330; index++) {
      await request('telemetry', 'POST', {
        timestamp: new Date(start + index * 2 * SECOND).toISOString(),
        host_profile: { hostname: 'growing-process' },
        cpu: { usage_percent: 30 }, ram: { usage_percent: 70 + index / 30 },
        disk: {}, top_processes: [{ pid: 123, name: 'growing-worker',
          started_at_ms: start - 310 * SECOND, memory_percent: 20 + index / 30 }],
      });
    }
    const detected = await alerts('growing-process');
    assert.equal(detected.filter((alert) =>
      alert.category === 'RAM_LEAK' && alert.metrics.processName === 'growing-worker').length, 1);
    for (let index = 0; index < 3; index++) {
      await measure('memory-saturation', Date.now() - (3 - index) * SECOND, { ram: 96 });
    }
    assert.ok((await alerts('memory-saturation')).some((alert) =>
      alert.category === 'RAM_LEAK' && alert.severity === 'CRITICAL'));
  });

  await t.test('measures lead time before the first critical reading using only past samples', async (t) => {
    const start = Date.now() - 15 * MINUTE;
    let simulatedNow = start;
    t.mock.method(Date, 'now', () => simulatedNow);
    async function replay(host, values, category, threshold, memory = false) {
      const step = memory ? 5 : 2;
      for (const [i, value] of values.entries()) {
        const time = start + i * step * SECOND;
        simulatedNow = time;
        if (memory) {
          await request('telemetry', 'POST', {
            timestamp: new Date(time).toISOString(), host_profile: { hostname: host },
            cpu: { usage_percent: 30 }, ram: { usage_percent: value }, disk: {},
            top_processes: [{ pid: 123, name: 'worker', started_at_ms: start - 360 * SECOND,
              memory_percent: value - 50 }],
          });
        } else {
          await measure(host, time, { cpu: 70, load: 80, temp: value });
        }
      }
      const events = (await alerts(host)).filter(a => a.category === category);
      const warning = events.reverse().find(a => a.severity === 'WARNING');
      const crossing = values.findIndex(v => v >= threshold);
      const lead = warning && crossing >= 0 ? crossing * step - (warning.detectedAtMs - start) / SECOND : null;
      console.log(host, { lead, warning: !!warning, critical: events.some(a => a.severity === 'CRITICAL') });
      if (crossing >= 0) assert.ok(events.some(a => a.severity === 'CRITICAL'));
      else assert.ok(!events.some(a => a.severity === 'CRITICAL'));
      return { lead, warning: !!warning };
    }
    const gpu = (name, values) => replay(name, values, 'THERMAL_THROTTLING', 86);
    const ramp = Array.from({ length: 41 }, (_, i) => 78 + i / 5);
    assert.ok((await gpu('gradual-heat', ramp)).lead > 0);
    assert.equal((await gpu('sudden-heat', [...Array(20).fill(60), 87])).lead, null);
    assert.equal((await gpu('normal-load', Array(41).fill(70))).warning, false);
    assert.equal((await gpu('brief-peak', [60, 80, 82, 84, 70, 60])).warning, false);
    assert.equal((await gpu('heat-then-recovery', [...ramp.slice(0, 18), 68, 65])).warning, true);
    const growth = Array.from({ length: 160 }, (_, i) => 70 + i * 0.15);
    assert.ok((await replay('gradual-ram', growth, 'RAM_LEAK', 92, true)).lead > 0);
    assert.equal((await replay('stable-ram', Array(130).fill(78), 'RAM_LEAK', 92, true)).warning, false);
  });

  await t.test('resets after a gap and keeps sustained disk activity informational', async () => {
    const host = 'sampling-gap';
    const now = Date.now() - SECOND;
    await measure(host, now - 40 * SECOND, { cpu: 89, noGpu: true });
    const newRun = await measure(host, now - 5 * SECOND, { noGpu: true, disk: 600 });
    assert.equal(newRun.workloadState, 'INSUFFICIENT_DATA');
    assert.deepEqual(await alerts(host), []);
    await measure(host, now - 3 * SECOND, { noGpu: true, disk: 600 });
    await measure(host, now, { noGpu: true, disk: 600 });
    assert.deepEqual((await alerts(host)).map((alert) => alert.severity), ['INFO']);
    const health = await request(`analysis/health-score?host=${host}`);
    assert.equal(health.activeAlertCount, 0);
    assert.equal(health.components.disk, 100);
  });

  await t.test('explains recorded bug checks separately from unexpected shutdowns', async () => {
    const host = 'crash-history';
    const now = Date.now() - SECOND;
    const event = (source, event_id, offset, message = 'test') => ({
      source, event_id, time: new Date(now - offset).toISOString(), message,
      event_type: 'Error', record_number: offset,
    });
    const ask = question => request('assistant/chat', 'POST', { host, question, provider: 'rag-local' });
    await measure(host, now, { errors: [
      event('Microsoft-Windows-Kernel-Power', 41, DAY),
      event('EventLog', 6008, DAY + 1), event('unrelated', 1001, DAY + 2),
      event('BugCheck', 1001, 31 * DAY),
    ] });
    assert.match((await ask('Mavi ekran aldım mı?')).answer, /0 mavi ekran kaydı/);
    await measure(host, now + 1, { errors: [
      event('Microsoft-Windows-WER-SystemErrorReporting', 1001, 12 * DAY, '0x00000101 (0x00000010)'),
      event('stornvme', 129, 12 * DAY + MINUTE),
      event('WindowsUpdateClient', 19, 12 * DAY + 2 * MINUTE),
      event('disk', 153, 12 * DAY - MINUTE),
    ] });
    const result = await ask('Neden mavi ekran yedim?');
    const xmp = await ask('XMP açınca mavi ekran alıyorum');
    assert.match(xmp.answer,/XMP.*bellek/);
    assert.doesNotMatch(xmp.answer,/CLOCK_WATCHDOG|0x00000101/);
    assert.ok(xmp.caseSources.some(c=>c.id==='CASE-MEMTEST'));
    assert.match(xmp.answer,/Windows kayıtları/);
    assert.match(result.answer, /CLOCK_WATCHDOG_TIMEOUT/);
    assert.deepEqual(result.caseSources.map(s => s.id), ['CASE-CLOCK-BIOS', 'CASE-CLOCK-CPU', 'MS-0x00000101']);
    assert.match(result.answer, /stornvme 129/);
    assert.doesNotMatch(result.answer, /WindowsUpdateClient|disk 153/);
    assert.match((await ask('Bu hafta mavi ekran oldu mu?')).answer, /0 mavi ekran kaydı/);
    assert.match((await ask('Ekran kartımın ömrü ne kadar kaldı?')).answer, /hesaplayamam/);
    assert.deepEqual(await alerts(host), []);
  });

  await t.test('retrieves cited forum observations without generating device diagnoses', async () => {
    const host = 'case-search';
    const ask = question => request('assistant/chat', 'POST', { host, question, provider: 'rag-local' });
    const catalog = await request('assistant/knowledge-base?limit=100');
    const cases = catalog.filter(c => c.sourceUrl);
    assert.equal(cases.length, 31);
    const learned = await ask('SSD bir anda kayboldu');
    assert.equal(learned.forumModelTopic, 'disk');
    assert.match(learned.answer, /diskin görünmemesi/);
    assert.deepEqual((await ask('İşlemci sıcaklığı ölçme programı önerisi')).caseSources, []);
    assert.equal(catalog.filter(e => e.id.startsWith('MS-')).length, 13);
    assert.equal(new Set(cases.map(c => c.sourceUrl)).size, cases.length);
    const found = new Set();
    for (const question of ['SSD bir anda kayboldu', 'GPU ısınması için benzer vaka var mı?', '0x101 ne demek?', '5600X mavi ekran', 'WHEA-Logger 18',
      'MEMORY_MANAGEMENT', 'MemTest86 hata verdi', 'Oyunda siyah ekran', 'nvlddmkm 153',
      'Batarya kapasitesi', 'SMART bekleyen sektör', 'NVMe salt okunur', '0x133', '0x9f', '0x116', '0xef',
      'Discord ekran paylaşırken çöküyor', 'UASPStor 129', 'SATA SSD kayboluyor', 'İşlemci boşta ısınıyor']) {
      const result = await ask(question);
      assert.match(result.answer, /kullanıcı beyanı/);
      assert.deepEqual(result.citedKnowledgeIds, result.caseSources.map(s => s.id));
      for (const c of result.caseSources) {
        if (c.id.startsWith('MS-')) { assert.ok(c.url.startsWith('https://learn.microsoft.com/')); continue; }
        assert.ok(cases.some(row => row.id === c.id && row.sourceUrl === c.url));
        found.add(c.id);
      }
    }
    assert.equal(found.size, cases.length);
    for (const question of ['0x1010', 'RAM kullanımı?', 'disk 153', 'Kernel-Power 41', 'Mavi ekran aldım']) {
      assert.deepEqual((await ask(question)).caseSources, []);
    }
    const matches = await request('assistant/knowledge-base?q=CLOCK_WATCHDOG_TIMEOUT');
    assert.equal(matches[0].id, 'CASE-CLOCK-BIOS');
    assert.deepEqual(await alerts(host), []);
  });

  await t.test('stores local diagnostics and estimates wear only after enough consistent observations', async () => {
    const host = 'reliability-test';
    const now = Date.now() - SECOND;
    const send = (age, wear, key = 'drive') => {
      const timestamp = new Date(now - age * DAY).toISOString();
      return request('telemetry', 'POST', { timestamp, host_profile: { hostname: host },
        cpu: { usage_percent: 15 }, ram: { usage_percent: 40 }, disk: {}, diagnostics: {
          measuredAt: timestamp, diskState: 'ok', dumpState: 'ok', batteryState: 'ok',
          disks: [{ key, model: 'Fixture', health: 'Healthy', source: 'NVMe SMART', kind: 'SSD', wear }],
          batteries: [{ key: 'bat', design: 50000, full: 35000 }],
          dumps: [{ writtenMs: now - 4 * DAY, status: 'ok', code: '0x00000101', process: 'game.exe', processor: '5' }],
        } });
    };
    const get = () => request('telemetry/diagnostics?host=' + host);
    const ask = question => request('assistant/chat', 'POST', { host, question, provider: 'rag-local' });
    await send(40, 1, 'replaced');
    for (let i = 0; i < 6; i++) await send(30 - i * 5, 10 + Math.floor(i / 2));
    assert.equal((await get()).disks[0].estimatedDays, null);
    await send(0, 13);
    const report = await get();
    assert.equal(report.disks[0].estimatedDays, 870);
    assert.equal(report.batteries[0].wear, 30);
    assert.match((await ask('Diskimin SMART durumu')).answer, /870 gün/);
    assert.match((await ask('Batarya sağlığım')).answer, /%30/);
    assert.match((await ask('Dökümü incele')).answer, /CLOCK_WATCHDOG_TIMEOUT.*game.exe/);
    assert.deepEqual((await alerts(host)).map(a => a.category), ['BATTERY_WEAR']);
  });

  await t.test('distinguishes a hit, observed miss, interrupted follow-up and pending forecasts', async () => {
    const host = 'follow-up';
    const now = Date.now() - SECOND;
    const service = app.get(TelemetryService).reliability;
    const start = now - HOUR;
    for (const [i, status] of ['hit', 'miss', 'unknown', 'pending'].entries()) {
      const time = i === 3 ? now : start + i * 15 * MINUTE;
      const s = { host, timestampMs: time, ramUsagePct: 78 };
      const a = { id: 900000 + i, category: 'RAM_LEAK', severity: 'WARNING' };
      await service.track(s, [a, a]);
      if (status === 'hit') await measure(host, time + 12 * SECOND, { ram: 93 });
      if (status === 'miss') for (let j = 1; j <= 40; j++) await measure(host, time + j * 15 * SECOND, { ram: 70 });
    }
    await service.settle(now);
    const result = await request('telemetry/outcomes?host=' + host);
    assert.deepEqual(result.counts, { hit: 1, miss: 1, unknown: 1, pending: 1 });
    assert.equal(result.entries.find(r => r.status === 'hit').leadSeconds, 12);
    assert.equal(await app.get(DataSource).getRepository(Outcome).countBy({ host }), 4);
  });

  await t.test('links SMART warnings only to subsequent health changes on the same disk', async t => {
    const host = 'disk-outcome';
    const now = Date.now();
    let clock = now - 8 * DAY;
    t.mock.method(Date, 'now', () => clock);
    const send = (key, health, pending) => {
      const timestamp = new Date(clock).toISOString();
      return request('telemetry', 'POST', { timestamp, host_profile: { hostname: host },
        cpu: { usage_percent: 10 }, ram: { usage_percent: 40 }, disk: {}, diagnostics: {
          measuredAt: timestamp, disks: [{ key, model: 'test', kind: 'HDD', health, source: 'ATA', smart197: pending }],
          batteries: [], dumps: [],
        } });
    };
    await send('first', 'Healthy', 1);
    clock += 15 * MINUTE;
    await send('other', 'Unhealthy', 0);
    clock += 15 * MINUTE;
    await send('first', 'Unhealthy', 1);
    clock = now;
    await app.get(TelemetryService).reliability.settle(now);
    const outcomes = await request('telemetry/outcomes?host=' + host);
    assert.equal(outcomes.counts.hit, 1);
    assert.equal(outcomes.entries[0].leadSeconds, 1800);
    const chat = await request('assistant/chat', 'POST', { host, question: 'Hangi tahminler gerçekleşti?' });
    assert.match(chat.answer, /1800 saniye/);
  });

  await t.test('uses only prior days at similar load on the same host for personal learning', () => {
    const now = Math.floor(Date.now()/HOUR)*HOUR;
    const hours = Array.from({ length: 9 }, (_, index) => ({ host: 'first', windowType: '1h', deviceWindowKey: 'ok',
      observedMinutes: 45, sampleCount: 900, underLoadSampleCount: 50, cpuAvg: 12, ramAvg: index ? 40 : 75,
      diskReadAvg: 2, diskWriteAvg: 3, windowStartIso: new Date(now-index*DAY-HOUR).toISOString(),
      windowEndIso: new Date(now-index*DAY).toISOString() }));
    hours[2].host = 'second';
    hours[3].underLoadSampleCount = 850;
    assert.equal(personalProfile(hours.slice(0,6), now).status, 'learning');
    const profile = personalProfile(hours, now);
    assert.equal(profile.status, 'changed');
    assert.equal(profile.metrics.find(m => m.name === 'RAM').days, 5);
  });

  await t.test('weekly heat uses repeated minute averages, not isolated peaks', async () => {
    const host = 'weekly-heat';
    const service = app.get(TelemetryService);
    const end = Math.floor(Date.now() / MINUTE) * MINUTE;
    for (let d = 1; d <= 3; d++) {
      for (let m = 0; m < 10; m++) {
        const at = end - d * DAY - m * MINUTE;
        await measure(host, at - SECOND, { temp: 83, cpuTemp: m === 0 ? 95 : 60 });
        await service.computeSummary('1m', host, at);
      }
    }
    const result = await request('assistant/chat', 'POST', { host, question: '1 haftadır fazla ısınıyor mu?' });
    assert.match(result.answer, /İşlemci: .*95°C. Hiçbir günde/);
    assert.match(result.answer, /Ekran kartı: .*83°C. 3 günde/);
    assert.match(result.answer, /tekrarlamış/);
    await measure(host, end - SECOND, { temp: 84 });
    await service.summarizeDevices('1m', end);
    await service.summarizeDevices('1m', end);
    const repeated = (await alerts(host)).filter(a => a.category === 'REPEATED_HEAT');
    assert.deepEqual(repeated.map(a => a.component), ['GPU']);
  });

  await t.test('weekly rollups select the device and the measurement period', async () => {
    const now = Date.now() - SECOND;
    await measure('week-a', now - 8 * DAY, { cpu: 100 });
    await measure('week-a', now - 2 * DAY, { cpu: 20 });
    await measure('week-a', now, { cpu: 60 });
    await measure('week-b', now - DAY, { cpu: 90 });
    const week = await request('telemetry/summarize?window=1w&host=week-a', 'POST');
    assert.equal(week.sampleCount, 2);
    assert.equal(week.observedMinutes, 2);
    assert.equal(week.cpuAvg, 40);
    assert.equal(Date.parse(week.windowEndIso) - Date.parse(week.windowStartIso), 7 * DAY);
    assert.equal((await request('telemetry/summaries?window=1w&host=week-a'))[0].id, week.id);
    const answer = await request('assistant/chat', 'POST', {
      host: 'week-a', question: 'Son hafta nasıldı?', period: '7d', provider: 'rag-local',
    });
    assert.equal(answer.weeklySummary.sampleCount, 2);
    assert.match(answer.answer, /Son 7 gün/);
    const report = await request('assistant/report', 'POST', {
      host: 'week-b', period: '7d', provider: 'rag-local',
    });
    assert.equal(report.riskLevel, 'UNKNOWN');
    assert.equal(report.weeklySummary.cpuAvg, 90);
    assert.match(report.executiveSummary, /Son 7 gün/);
  });

  await t.test('Turkish periods select explicit dates, calendar months and rolling comparisons',()=>{
    const {parseHistoryPeriod:parse}=require('../dist/analysis/history-period');
    const end=+new Date(2026,11,23,15,30);
    for(const [q,n] of [['bir aydir',30],['iki aylik degisim',60],['son 3 gundur',3],['4 hafta',28],['1 yil',365]]){
      const p=parse(q,end).periods[0]; assert.equal(p.end-p.start,n*DAY);
    }
    assert.equal(parse('son iki ay',end).split,end-30*DAY);
    assert.equal(parse('gecen aya gore',end).periods[0].start,+new Date(2026,10,1));
    assert.equal(parse('son 30 gunu onceki 30 gunle karsilastir',end).periods.length,2);
    assert.equal(parse('18-21 aralik 2026',end).periods[0].start,+new Date(2026,11,18));
    assert.equal(parse('18.12.2026 ile 21.12.2026 arasi',end).periods[0].end,+new Date(2026,11,22));
    assert.ok(parse('31.02.2026',end).error);
    assert.ok(parse('son 400 gun',end).error);
  });

  await t.test('monthly chat uses archived summaries and keeps devices, missing data and periods separate',async()=>{
    const service=app.get(TelemetryService),host='range-fixture';
    const now=Math.floor(Date.now()/HOUR)*HOUR;
    for(const ago of [50,48,46,15,12,9]){
      const at=now-ago*DAY;
      await measure(host,at+MINUTE,{temp:ago>30?55:65});
      await service.computeSummary('1h',host,at+HOUR);
    }
    await measure('range-other',now-12*DAY+MINUTE,{temp:99});
    await service.computeSummary('1h','range-other',now-12*DAY+HOUR);
    const ask=question=>request('assistant/chat','POST',{host,question,provider:'rag-local'});
    const month=await ask('Bir aydır ekran kartım ne halde?');
    assert.match(month.answer,/Son 30 gün/);
    assert.match(month.answer,/en yüksek 65 °C/);
    assert.doesNotMatch(month.answer,/99 °C|Son 7 gün|55 °C/);
    assert.match(month.answer,/veri yetersiz/);
    const diff=await ask('Ekran kartım son iki ayda nasıl değişti?');
    assert.match(diff.answer,/55 °C → 65 °C \(\+10 °C\)/);
    assert.equal(diff.weeklySummary,null);
    assert.match((await ask('Dün işlemcim nasıldı?')).answer,/ölçüm özeti yok/);
  });

  await t.test('archives old samples before deleting raw data and retains alert evidence', async () => {
    const now = Math.floor(Date.now() / HOUR) * HOUR;
    const host = 'retention-fixture';
    const old = now - 2 * DAY + 10 * MINUTE;
    const evidence = await measure(host, old, { cpuTemp: 78, ramTemp: 37 });
    await measure(host, old + 10 * MINUTE, { cpuTemp: 42 });
    await measure(host, now - 8 * DAY + MINUTE, { cpuTemp: 49 });
    await measure(host, now - 91 * DAY + MINUTE, { cpuTemp: 68 });
    const archive=app.get(TelemetryService);
    for(const age of [180,370]){
      const at=Math.floor(now/DAY)*DAY-age*DAY;
      await measure('annual-fixture',at+MINUTE,{temp:57});
      await archive.computeSummary('1h','annual-fixture',at+HOUR);
      await archive.computeSummary('1d','annual-fixture',at+DAY);
    }
    const source = app.get(DataSource);
    const snapshots = source.getRepository(TelemetrySnapshot);
    const alert = await source.getRepository(AnomalyAlert).save({
      host, detectedAtMs: old + MINUTE, detectedAtIso: new Date(old + MINUTE).toISOString(),
      category: 'THERMAL_THROTTLING', severity: 'WARNING', component: 'GPU', title: 'Evidence fixture',
      description: 'Evidence fixture', confidence: 0.9, metricsJson: '{}',
    });
    const service = app.get(TelemetryService);
    await service.runRetention(now, now);
    await service.runRetention(now, now);
    for(const type of ['1h','1d']){
      const remaining=await service.getSummaries(type,10,'annual-fixture');
      assert.equal(remaining.length,1);
      assert.equal(Date.parse(remaining[0].windowStartIso),Math.floor(now/DAY)*DAY-180*DAY);
    }
    assert.deepEqual((await snapshots.findBy({ host })).map((sample) => sample.id), [evidence.id]);
    const history = await request(`telemetry/alert-context/${alert.id}`);
    assert.equal(history.samples.length, 1);
    assert.equal(history.samples[0].cpuTempC, 78);
    assert.equal(history.samples[0].ramTempC, 37);
    const minute = await request(`telemetry/summaries?host=${host}&window=1m`);
    assert.equal(minute.length, 2);
    const hours = await request(`telemetry/summaries?host=${host}&window=1h`);
    const days = await request(`telemetry/summaries?host=${host}&window=1d`);
    assert.equal(hours.length, 2);
    assert.equal(days.length, 2);
    assert.equal(days[0].sampleCount, 2);
    assert.equal(days[0].cpuTempAvg, 60);
    assert.equal(days[0].ramTempAvg, 37);
    const week = await service.computeSummary('1w', host, now);
    assert.equal(week.sampleCount, 2);
    assert.equal(week.cpuTempMax, 78);
    assert.equal(week.ramTempAvg, 37);
  });

  await t.test('compares stable five-minute windows at like power and load and alerts once per component', async (t) => {
    const host = 'cooling-test';
    const service = app.get(TelemetryService);
    const end = Math.floor(Date.now() / DAY) * DAY - 10 * HOUR;
    t.mock.method(Date, 'now', () => end);
    const send = (time, hot) => request('telemetry', 'POST', {
      timestamp: new Date(time).toISOString(), host_profile: { hostname: host, cpu_model: 'TestCPU' },
      cpu: { usage_percent: 62 }, ram: { usage_percent: 30 }, disk: {},
      sensors: { cpu_temp_c: 68, cpu_package_power_w: 55,
        fan_rpms: [{ name: 'CPU Fan', rpm: hot ? 1200 : 2000 }],
        fan_controls: [{ name: 'CPU Fan', percent: 80 }] },
      gpu: [{ name: 'Test GPU', id: 0, temperature_c: hot ? 78 : 65, power_draw_w: 150,
        load_percent: 86, fan_speed_percent: hot ? 70 : 50, fan_speed_rpm: hot ? 1900 : 1500 }],
    });
    for (const d of [26, 25, 24, 2, 0]) {
      const boundary = end - d * DAY;
      for (let i = 0; i < 30; i++) await send(boundary - (i + 1) * 20 * SECOND, d <= 2);
      await service.updateCooling(host, boundary - 10 * MINUTE, boundary);
    }
    assert.deepEqual((await alerts(host)).filter(a => a.category === 'COOLING_DRIFT'), []);
    for (let i = 0; i < 2; i++) await service.updateCooling(host, end - 5 * MINUTE, end, true);
    const results = await request('telemetry/cooling-profile?host=' + host);
    const [cpu, gpu] = results;
    assert.equal(cpu.fan, true);
    assert.equal(cpu.heat, false);
    assert.equal(gpu.heat, true);
    assert.equal(gpu.fan, false);
    assert.equal(gpu.deltaC, 13);
    assert.equal(gpu.before.rpm, 1500);
    assert.equal(gpu.now.rpm, 1900);
    assert.equal((await alerts(host)).filter(a => a.category === 'COOLING_DRIFT').length, 2);
    assert.deepEqual(await request('telemetry/cooling-profile?host=unknown-cooling'), []);
    const chat = await request('assistant/chat', 'POST', { host, question: 'Ekran kartım aynı güçte eskisinden daha mı sıcak?' });
    assert.match(chat.answer, /150 W.*65°C.*78°C.*\+13°C/);
    assert.equal(chat.caseSources[0].id,'CASE-GPU-AIRFLOW');
    const month = await request('assistant/chat','POST',{host,question:'Ekran kartım son bir ayda daha çok ısındı mı?'});
    assert.match(month.answer,/Son 4 hafta.*\+13 °C/);
    assert.doesNotMatch(chat.answer, /İşlemci/);
    console.log('cooling profile', cpu.text, gpu.text);
  });

  await t.test('rejects short, unmatched or isolated changes in cooling', () => {
    const end = Date.UTC(2026, 11, 22, 14);
    const point = { part: 'GPU', device: 'adapter', temp: 65, load: 85, watts: 150, rpm: 1800, control: 60 };
    const data = [25, 24, 23, 2, 0].flatMap(d => [1, 0].map(i =>
      ({ ...point, time: end - d * DAY - i * 5 * MINUTE })));
    const run = (change, device = 'adapter') => compareCooling(
      data.map((p, i) => i >= 6 ? { ...p, ...change(i) } : p), 'GPU', device, end);
    assert.equal(run(() => ({ temp: 79, watts: 200 })).status, 'learning');
    assert.equal(run(() => ({ temp: 79, load: 55 })).status, 'learning');
    assert.equal(run(() => ({}), 'other').status, 'insufficient');
    assert.equal(run(i => ({ temp: i >= 8 ? 79 : 65 })).status, 'stable');
    assert.equal(run(() => ({ rpm: 1000, control: 35 })).status, 'stable');
    assert.equal(run(() => ({ rpm: null, control: null })).status, 'stable');
    assert.equal(run(() => ({ temp: 67 })).status, 'stable');
    const samples = Array.from({ length: 15 }, (_, i) => ({ ...point, time: end - (i + 1) * 20 * SECOND }));
    assert.equal(summarizeCooling(samples.slice(0, 9), end).length, 0);
    assert.equal(summarizeCooling(samples.map((p, i) => i < 3 ? { ...p, watts: 60 } : p), end).length, 0);
    assert.equal(summarizeCooling(samples.map((p, i) => i === 2 ? { ...p, device: 'other' } : p), end).length, 0);
    assert.equal(compareCooling(data.map(p => ({ ...p, time: p.time - 100 * DAY })), 'GPU', 'adapter', end).status, 'insufficient');
    const weeks = [[65, 1500], [68, 1550], [72, 1700], [78, 1900]];
    const history = weeks.flatMap(([temp, rpm], week) => Array.from({ length: 14 }, (_, i) =>
      ({ ...point, temp, rpm, time: end - (27 - 7 * week - Math.floor(i / 2)) * DAY - (i % 2) * 5 * MINUTE })));
    const result = compareCooling(history, 'GPU', 'adapter', end);
    assert.equal(result.deltaC, 13);
    assert.deepEqual(result.weeks.map(w=>w.temp),[65,68,72,78]);
    assert.deepEqual(result.weeks.map(w=>w.rpm),[1500,1550,1700,1900]);
    assert.equal(result.monthDelta,13);
    assert.equal(result.heat, true);
    assert.equal(result.fan, false);
    assert.equal(result.referenceDays, 7);
    assert.equal(result.recentDays, 7);
    assert.equal(compareCooling(history, 'GPU', 'adapter', end - 14 * DAY).status, 'stable');
    console.log('Four-week scenario:', result.text);
  });

  await t.test('answers the requested component and ties event-specific advice to recorded evidence', async () => {
    const host = 'assistant-evidence';
    const timestamp = new Date(Date.now() - SECOND).toISOString();
    const snapshot = {
      timestamp, host_profile: { hostname: host }, cpu: { usage_percent: 10 },
      ram: { usage_percent: 40 }, disk: { partitions: [{ usage_percent: 91 }] },
      sensors: { cpu_temp_c: 47.9 }, gpu: [{ temperature_c: 42, load_percent: 14 }],
    };
    await request('telemetry', 'POST', snapshot);
    const ask = (question) => request('assistant/chat', 'POST', { host, question, provider: 'rag-local' });
    const cpu = await ask('İşlemci sıcaklığım kaç derece?');
    assert.match(cpu.answer, /CPU sıcaklığı 47\.9°C/);
    assert.doesNotMatch(cpu.answer, /GPU sıcaklığı|disk bölümü/);
    const disk = await ask('Diskimde sorun var mı? SATA kablosu mu?');
    assert.match(disk.answer, /disk bölümü %91/);
    assert.notEqual(cpu.answer, disk.answer);
    assert.ok(!disk.citedKnowledgeIds.includes('KB-DISK-51-153'));
    assert.doesNotMatch(disk.answer, /SATA|zaman aşımı/);

    const id153 = { record_number: 941, event_id: 153, source: 'nvlddmkm',
      event_type: 'Warning', time: timestamp, message: 'Synthetic GPU event' };
    await request('telemetry', 'POST', { ...snapshot, hardware_errors: [id153] });
    const gpu = await ask('Ekran kartında sorun var mı?');
    const hot=await ask('Ekran kartım oyunlarda çok ısınıyor, sebebi ne olabilir?');
    assert.match(hot.answer,/Ekran kartı 42°C/);
    assert.match(hot.answer,/Son 7 gün/);
    assert.match(hot.answer,/nvlddmkm 153/);
    assert.ok(hot.caseSources.some(c=>c.id==='CASE-GPU-AIRFLOW'));
    assert.match((await ask('İşlemci sıcaklığı ölçme programı önerir misin?')).answer,/Libre Hardware Monitor/);
    assert.ok(gpu.citedKnowledgeIds.includes('KB-NVLDDMKM-14'));
    assert.doesNotMatch(gpu.answer, /Disk Event ID/);

    await request('telemetry', 'POST', { ...snapshot,
      hardware_errors: [{ ...id153, record_number: 942, source: 'disk' }] });
    const withDiskEvent = await ask('Diskimde hata var mı?');
    assert.ok(withDiskEvent.citedKnowledgeIds.includes('KB-DISK-51-153'));
    assert.match(withDiskEvent.answer, /Disk Event ID/);
    assert.doesNotMatch(withDiskEvent.answer, /nvlddmkm/);
  });

  await t.test('Gemini writes the answer from scoped evidence; failures and unsupported numbers fall back locally', async (t) => {
    const host = 'gemini-chat-evidence';
    await measure(host, Date.now() - 2 * HOUR, { cpu: 27, cpuTemp: 58.3 });
    await measure(host, Date.now() - SECOND, { cpu: 27, cpuTemp: 58.3 });
    const config = app.get(ConfigService);
    const oldKey = config.get('GEMINI_API_KEY');
    config.set('GEMINI_API_KEY', 'mock-gemini-key');
    t.after(() => {
      config.set('GEMINI_API_KEY', oldKey);
      if (oldKey === undefined) delete process.env.GEMINI_API_KEY;
    });
    const originalFetch = globalThis.fetch;
    const questions = [];
    const unsafeDiagnosis = 'SATA kablosu arızalı, CPU sıcaklığı 105°C.';
    t.mock.method(globalThis, 'fetch', (url, options) => {
      if (!url.startsWith('https://generativelanguage.googleapis.com/')) return originalFetch(url, options);
      const payload = JSON.parse(options.body);
      const input=JSON.parse(payload.contents[0].parts[0].text);
      questions.push(input);
      assert.equal(options.headers['x-goog-api-key'], 'mock-gemini-key');
      assert.ok(!url.includes('mock-gemini-key'));
      assert.ok(!options.body.includes(host));
      assert.ok(!options.body.includes('private@example.org'));
      assert.equal(payload.generationConfig.responseMimeType,'application/json');
      assert.ok(payload.generationConfig.responseJsonSchema.properties.answer);
      if(input.soru==='Bağlantı yoksa?')return Promise.resolve(new Response(null,{status:503}));
      if(input.soru==='Boş yanıt?')return Promise.resolve(Response.json({candidates:[]}));
      const answer=input.soru==='Yanlış ölçüm?'?unsafeDiagnosis:'Gemini yanıtı. '+(input.sonOlcum.CPU?'İşlemci 58,3°C.':'Bellek ayarlarını kontrol et.');
      return Promise.resolve(Response.json({candidates:[{content:{parts:[{text:JSON.stringify({answer})}]}}]}));
    });
    const ask = (question) => request('assistant/chat', 'POST', {host,question,provider:'gemini'});
    const temp = await ask('Kaç dereceye çıkmış işlemci? private@example.org');
    assert.equal(temp.provider,'gemini');
    assert.equal(temp.answer,'Gemini yanıtı. İşlemci 58,3°C.');
    assert.equal(questions[0].sonOlcum.CPU.derece,58.3);
    assert.ok(!questions[0].sonOlcum.GPU);
    const xmp=await ask('XMP açınca mavi ekran alıyorum');
    assert.equal(xmp.provider,'gemini');
    assert.match(xmp.answer,/Gemini yanıtı/);
    assert.ok(xmp.caseSources.some(c=>c.id==='CASE-MEMTEST'));
    assert.ok(questions[1].bulgular.some(s=>s.includes('Windows')));
    assert.ok(questions[1].benzerVakalar.length>0);
    const weekly=await ask('Bu hafta nasıldı?');
    assert.equal(weekly.provider,'gemini');
    assert.ok(questions[2].haftalik);
    for(const question of ['Bağlantı yoksa?','Boş yanıt?','Yanlış ölçüm?']){
      const result=await ask(question);
      assert.equal(result.provider,'rag-local');
      assert.doesNotMatch(result.answer,/105°C|SATA/);
    }
    const report = await request('assistant/report', 'POST', { host, provider: 'gemini' });
    assert.equal(report.provider, 'rag-local');
    assert.match(report.executiveSummary, /58\.3°C/);
    assert.equal(questions.filter(q=>q.soru==='Bağlantı yoksa?').length,2);
    assert.equal(questions.length, 7);
  });
  await t.test('disk capacity keeps sampling and sends at most one alert per 24 hours per host', async () => {
    const host = 'disk-capacity';
    const now = Date.now() - 45 * SECOND;
    const repo = app.get(DataSource).getRepository(AnomalyAlert);
    assert.equal((await measure(host, now, { diskUsage: 92 })).detectedAlerts, 1);
    assert.equal((await measure(host, now + 31 * SECOND, { diskUsage: 96.4 })).detectedAlerts, 0);
    assert.equal((await request(`telemetry/latest?host=${host}`)).diskMaxUsagePct, 96.4);
    const [first] = await alerts(host);
    assert.equal(first.severity, 'WARNING');
    assert.equal((await request(`analysis/alerts/groups?host=${host}`)).active.length, 1);
    await measure(host, now + 33 * SECOND, { diskUsage: 88 });
    assert.equal((await request(`analysis/alerts/groups?host=${host}`)).active.length, 0);
    await measure(host, now + 34 * SECOND, { diskUsage: 96.4 });
    await request(`analysis/alerts/${first.id}/ack`, 'PATCH');
    assert.equal((await measure(host, now + 35 * SECOND, { diskUsage: 96.4 })).detectedAlerts, 0);
    assert.equal((await measure('disk-capacity-other', now, { diskUsage: 96.4 })).detectedAlerts, 1);
    const next = now + 36 * SECOND;
    await repo.update(first.id, { detectedAtMs: next - DAY });
    assert.equal((await measure(host, next, { diskUsage: 96.4 })).detectedAlerts, 1);
    assert.deepEqual((await alerts(host)).map((alert) => alert.severity), ['CRITICAL', 'WARNING']);
  });

  await t.test('GPU fan alerts prefer measured RPM over the control percentage', async () => {
    const now = Date.now() - SECOND;
    await measure('fan-spinning', now, { temp: 87, fan: 0, fanRpm: 1200 });
    await measure('fan-stopped', now, { temp: 87, fan: null, fanRpm: 0 });
    assert.ok(!(await alerts('fan-spinning')).some((alert) => alert.category === 'GPU_FAN_FAILURE'));
    assert.ok((await alerts('fan-stopped')).some((alert) => alert.category === 'GPU_FAN_FAILURE'));
  });

  await t.test('personal advice combines same-device disk history and Windows events only once', async () => {
    const host='personal-storage';
    const end=Date.now();
    for (const offset of [15*MINUTE,0]) {
      const timestamp=new Date(end-offset).toISOString();
      await request('telemetry','POST',{timestamp,host_profile:{hostname:host},cpu:{usage_percent:12},
        ram:{usage_percent:50},disk:{},hardware_errors:offset?[]:[{source:'stornvme',event_id:129,
          event_type:'Warning',time:timestamp,record_number:918,message:'slow'}],
        diagnostics:{measuredAt:timestamp,batteries:[],dumps:[],disks:[{key:'one',model:'Test NVMe',kind:'SSD',
          source:'NVMe SMART',health:'Healthy',mediaErrors:offset?0:2}]}});
    }
    const profile=await request('telemetry/personal-profile?host='+host);
    assert.equal(profile.fusion.warning,true);
    assert.match(profile.text,/hata sayacı arttı/);
    const service=app.get(TelemetryService);
    await service.notifyPersonal(host,end);
    await service.notifyPersonal(host,end);
    const repo=app.get(DataSource).getRepository(AnomalyAlert);
    assert.equal(await repo.countBy({host,category:'PERSONAL_PATTERN'}),1);
    assert.equal(await repo.countBy({host,category:'SMART_HEALTH'}),1);
    const chat=await request('assistant/chat','POST',{host,question:'Bilgisayarıma özel hibrit model ne söylüyor?'});
    assert.match(chat.answer,/hata sayacı arttı/);
  });
});
