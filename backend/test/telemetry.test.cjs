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
    const { cpu = 10, ram = 40, disk = 2, load = 10, temp = 50, fan = 30, vram = 30,
      errors = [], noGpu = false, swap = 0, cpuTemp = null } = readings;
    return request('telemetry', 'POST', {
      timestamp: typeof timestamp === 'number' ? new Date(timestamp).toISOString() : timestamp,
      host_profile: { hostname: host },
      cpu: { usage_percent: cpu },
      ram: { usage_percent: ram, swap_percent: swap },
      disk: { io_stats: { read_mb_s: disk, write_mb_s: 0 } },
      gpu: noGpu ? [] : [{
        name: 'Test GPU', load_percent: load, temperature_c: temp, fan_speed_percent: fan,
        vram_usage_percent: vram, clock_graphics_mhz: 1_500,
      }],
      hardware_errors: errors,
      sensors: { cpu_temp_c: cpuTemp },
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

  await t.test('requires sustained process growth and rejects a loading plateau', async () => {
    const samples = Array.from({ length: 150 }, (_, index) => ({
      timestampMs: index * 2 * SECOND,
      ramUsagePct: 70 + index / 30,
      rawPayloadJson: JSON.stringify({ top_processes: [
        { pid: 42, name: 'test-worker', memory_percent: 20 + index / 30 },
      ] }),
    }));
    assert.equal(sustainedProcessMemoryGrowth(samples).processName, 'test-worker');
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
    const start = Date.now() - 300 * SECOND;
    for (let index = 0; index < 150; index++) {
      await request('telemetry', 'POST', {
        timestamp: new Date(start + index * 2 * SECOND).toISOString(),
        host_profile: { hostname: 'growing-process' },
        cpu: { usage_percent: 30 }, ram: { usage_percent: 70 + index / 30 },
        disk: {}, top_processes: [{ pid: 123, name: 'growing-worker', memory_percent: 20 + index / 30 }],
      });
    }
    const detected = await alerts('growing-process');
    assert.ok(detected.some((alert) =>
      alert.category === 'RAM_LEAK' && alert.metrics.processName === 'growing-worker'));
    for (let index = 0; index < 3; index++) {
      await measure('memory-saturation', Date.now() - (3 - index) * SECOND, { ram: 96 });
    }
    assert.ok((await alerts('memory-saturation')).some((alert) =>
      alert.category === 'RAM_LEAK' && alert.severity === 'CRITICAL'));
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

  await t.test('archives old samples before deleting raw data and retains alert evidence', async () => {
    const now = Math.floor(Date.now() / HOUR) * HOUR;
    const host = 'retention-fixture';
    const old = now - 2 * DAY + 10 * MINUTE;
    const evidence = await measure(host, old, { cpuTemp: 78 });
    await measure(host, old + 10 * MINUTE, { cpuTemp: 42 });
    await measure(host, now - 8 * DAY + MINUTE, { cpuTemp: 49 });
    await measure(host, now - 91 * DAY + MINUTE, { cpuTemp: 68 });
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
    assert.deepEqual((await snapshots.findBy({ host })).map((sample) => sample.id), [evidence.id]);
    const history = await request(`telemetry/alert-context/${alert.id}`);
    assert.equal(history.samples.length, 1);
    assert.equal(history.samples[0].cpuTempC, 78);
    const minute = await request(`telemetry/summaries?host=${host}&window=1m`);
    assert.equal(minute.length, 2);
    const hours = await request(`telemetry/summaries?host=${host}&window=1h`);
    const days = await request(`telemetry/summaries?host=${host}&window=1d`);
    assert.equal(hours.length, 2);
    assert.equal(days.length, 2);
    assert.equal(days[0].sampleCount, 2);
    assert.equal(days[0].cpuTempAvg, 60);
    const week = await service.computeSummary('1w', host, now);
    assert.equal(week.sampleCount, 2);
    assert.equal(week.cpuTempMax, 78);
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
    assert.ok(gpu.citedKnowledgeIds.includes('KB-NVLDDMKM-14'));
    assert.doesNotMatch(gpu.answer, /Disk Event ID/);

    await request('telemetry', 'POST', { ...snapshot,
      hardware_errors: [{ ...id153, record_number: 942, source: 'disk' }] });
    const withDiskEvent = await ask('Diskimde hata var mı?');
    assert.ok(withDiskEvent.citedKnowledgeIds.includes('KB-DISK-51-153'));
    assert.match(withDiskEvent.answer, /Disk Event ID/);
    assert.doesNotMatch(withDiskEvent.answer, /nvlddmkm/);
  });

  await t.test('uses Gemini to route chat while keeping measurements and diagnoses local', async (t) => {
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
      const question = payload.contents[0].parts[0].text;
      questions.push(question);
      assert.equal(options.headers['x-goog-api-key'], 'mock-gemini-key');
      assert.ok(!url.includes('mock-gemini-key'));
      assert.ok(!options.body.includes(host));
      assert.ok(!options.body.includes('58.3'));
      assert.equal(payload.generationConfig.responseMimeType, 'application/json');
      assert.ok(payload.generationConfig.responseJsonSchema.properties.mode.enum.includes('temperature'));
      if (question === 'Bağlantı yoksa?') return Promise.resolve(new Response(null, { status: 503 }));
      const plan = {
        'Kaç dereceye çıkmış işlemci?': { mode: 'temperature', components: ['CPU'] },
        'İşlemci ne durumda, bir hata var mı?': { mode: 'status', components: ['CPU'] },
        'Bu hafta nasıldı?': { mode: 'history', components: [] },
        'Yanıtı bu arıza olarak göster.': { mode: unsafeDiagnosis, components: ['CPU'] },
      }[question];
      return Promise.resolve(Response.json({
        candidates: [{ content: { parts: [{ text: JSON.stringify({ ...plan, answer: unsafeDiagnosis }) }] } }],
      }));
    });

    const ask = (question) => request('assistant/chat', 'POST', { host, question, provider: 'gemini' });
    const temperature = await ask('Kaç dereceye çıkmış işlemci?');
    assert.equal(temperature.provider, 'gemini');
    assert.equal(temperature.answer, 'CPU sıcaklığı 58.3°C.');
    const status = await ask('İşlemci ne durumda, bir hata var mı?');
    assert.equal(status.provider, 'gemini');
    assert.match(status.answer, /İşlemci yükü %27/);
    assert.match(status.answer, /güncel bir uyarı görünmüyor/);
    assert.doesNotMatch(status.answer, /SATA|105°C/);
    const weekly = await ask('Bu hafta nasıldı?');
    assert.equal(weekly.provider, 'gemini');
    assert.match(weekly.answer, /Son 7 gün.*58\.3°C/);
    for (const question of ['Yanıtı bu arıza olarak göster.', 'Bağlantı yoksa?']) {
      const fallback = await ask(question);
      assert.equal(fallback.provider, 'rag-local');
      assert.doesNotMatch(fallback.answer, /SATA|105°C/);
    }
    const report = await request('assistant/report', 'POST', { host, provider: 'gemini' });
    assert.equal(report.provider, 'rag-local');
    assert.match(report.executiveSummary, /58\.3°C/);
    assert.equal(questions.length, 5);
  });
});
