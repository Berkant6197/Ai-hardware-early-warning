// Read the recorded database into memory. Replay never writes to the source file.
const fs = require('node:fs');
const path = require('node:path');
const { createRequire } = require('node:module');
const backendRequire = createRequire(path.resolve(__dirname, '../backend/package.json'));
backendRequire('reflect-metadata');
const { DataSource } = backendRequire('typeorm');
const { TelemetrySnapshot } = require('../backend/dist/telemetry/entities/telemetry-snapshot.entity');
const { TelemetrySummary } = require('../backend/dist/telemetry/entities/telemetry-summary.entity');
const { HardwareErrorEvent } = require('../backend/dist/telemetry/entities/hardware-error-event.entity');
const { AnomalyAlert } = require('../backend/dist/analysis/entities/anomaly-alert.entity');
const { AnomalyDetectorService } = require('../backend/dist/analysis/anomaly-detector.service');

async function main() {
  const folder = path.resolve(process.argv[2] || 'backend/data/live-test');
  const markers = fs.readFileSync(path.join(folder, 'events.jsonl'), 'utf8')
    .replace(/^\uFEFF/, '').trim().split(/\r?\n/).map(JSON.parse);
  const start = Date.parse(markers.find((event) => event.event === 'game_started').timestamp);
  const stop = Date.parse(markers.find((event) => event.event === 'game_stopped').timestamp);
  const connection = new DataSource({
    type: 'sqljs', database: fs.readFileSync(path.join(folder, 'telemetry.sqlite')),
    autoSave: false, synchronize: false,
    entities: [TelemetrySnapshot, TelemetrySummary, HardwareErrorEvent, AnomalyAlert],
  });
  await connection.initialize();
  try {
    const snapshots = connection.getRepository(TelemetrySnapshot);
    const alerts = connection.getRepository(AnomalyAlert);
    const originals = await alerts.find();
    await alerts.clear();
    const detector = new AnomalyDetectorService(alerts, snapshots, connection.getRepository(HardwareErrorEvent));
    const rows = (await snapshots.find({ order: { timestampMs: 'ASC', id: 'ASC' } }))
      .filter((sample) => Number(sample.timestampMs) < stop + 300_000);
    for (const sample of rows) {
      await detector.evaluateSnapshot(sample, JSON.parse(sample.rawPayloadJson));
    }
    const replayed = await alerts.find({ order: { detectedAtMs: 'ASC' } });
    const phases = [['daily', 0, start], ['game', start, stop], ['cooldown', stop, stop + 300_000]];
    const result = {
      createdAt: new Date().toISOString(),
      method: 'Original measurement times, host-specific historical windows; in-memory database.',
      limitation: 'This recording informed the change. Independent sessions are needed for generalization.',
      phases: phases.map(([phase, from, to]) => {
        const inPhase = (alert) => Number(alert.detectedAtMs) >= from && Number(alert.detectedAtMs) < to;
        const old = originals.filter(inPhase);
        const fresh = replayed.filter(inPhase);
        return { phase, samples: rows.filter((s) => s.timestampMs >= from && s.timestampMs < to).length,
          originalWarnings: old.filter((a) => a.severity !== 'INFO').length,
          replayWarnings: fresh.filter((a) => a.severity !== 'INFO').length,
          replayInfo: fresh.filter((a) => a.severity === 'INFO').length,
          alerts: fresh.map((a) => ({ time: a.detectedAtIso, category: a.category,
            severity: a.severity, metrics: JSON.parse(a.metricsJson) })) };
      }),
    };
    fs.writeFileSync(path.join(folder, 'replay-results.json'), JSON.stringify(result, null, 2));
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await connection.destroy();
  }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
