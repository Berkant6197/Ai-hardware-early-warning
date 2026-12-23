// Node 24, after building backend. Source data stay read-only. Only alert counts leave memory.
const fs = require('node:fs');
const path = require('node:path');
const backend = require('node:module').createRequire(path.resolve(__dirname, '../backend/package.json'));
backend('reflect-metadata');
const { DataSource } = backend('typeorm');
const { AnomalyAlert } = backend('./dist/analysis/entities/anomaly-alert.entity');
const { AnomalyDetectorService } = backend('./dist/analysis/anomaly-detector.service');
const { MAX_SAMPLE_GAP_MS } = backend('./dist/analysis/workload');
const horizon = 600_000;

async function main() {
  // The collector replaces the SQLite file as it saves. Freeze a single image for the replay.
  const SQL = await backend('sql.js')();
  const db = new SQL.Database(fs.readFileSync(process.argv[2] || path.join(__dirname, '../backend/data/live-test/telemetry.sqlite')));
  if (db.exec('PRAGMA quick_check')[0].values[0][0] !== 'ok') throw new Error('Incomplete snapshot');
  const output = new DataSource({ type: 'sqljs', entities: [AnomalyAlert], synchronize: true });
  await output.initialize();
  try {
    const alerts = output.getRepository(AnomalyAlert);
    const buffer = [];
    const snapshots = {
      async find({ where, take }) {
        const [start, end] = where.timestampMs.value;
        return buffer.slice(-take).filter(s => s.timestampMs >= start && s.timestampMs <= end).reverse();
      },
    };
    const detector = new AnomalyDetectorService(alerts, snapshots, null);
    const sessions = [];
    let previous, session, samples = 0;
    const query = db.prepare('SELECT * FROM telemetry_snapshots ORDER BY host, timestampMs, id');
    while (query.step()) {
      const row = query.getAsObject();
      if (!previous || previous.host !== row.host || row.timestampMs - previous.timestampMs > MAX_SAMPLE_GAP_MS) {
        buffer.length = 0;
        session = { host: row.host, start: row.timestampMs, crossings: [] };
        sessions.push(session);
      }
      if (row.ramUsagePct >= 92 && (buffer.length === 0 || previous.ramUsagePct < 92)) {
        session.crossings.push(row.timestampMs);
      }
      session.end = row.timestampMs;
      buffer.push(row);
      if (buffer.length > 3001) buffer.shift();
      await detector.evaluateSnapshot(row);
      previous = row;
      samples++;
    }
    query.free();
    const warnings = await alerts.findBy({ category: 'RAM_LEAK', severity: 'WARNING' });
    const critical = await alerts.findBy({ category: 'RAM_LEAK', severity: 'CRITICAL' });
    const stats = { samples, sessions: sessions.length, warnings: warnings.length, hits: 0, noCrossing: 0,
      criticalRecords: critical.length, episodeDetails: [],
      incompleteFollowup: 0, eligibleEpisodes: 0, preceded: 0, insufficientHistory: 0 };
    for (const s of sessions) {
      const times = warnings.filter(a => a.host === s.host && a.detectedAtMs >= s.start && a.detectedAtMs <= s.end)
        .map(a => Number(a.detectedAtMs));
      // Group repeated crossings within ten minutes. Evaluate the first onset per group.
      const episodes = s.crossings.filter((t, i, all) => !i || t - all[i - 1] > horizon);
      for (const t of times) {
        if (episodes.some(e => e > t && e <= t + horizon)) stats.hits++;
        else if (s.end - t >= horizon) stats.noCrossing++;
        else stats.incompleteFollowup++;
      }
      for (const e of episodes) {
        const next = critical.filter(a => a.host === s.host && a.detectedAtMs >= e && a.detectedAtMs <= Math.min(e + horizon, s.end))
          .sort((a, b) => a.detectedAtMs - b.detectedAtMs)[0];
        stats.episodeDetails.push({ historySeconds: Math.round((e - s.start) / 1000),
          criticalDelaySeconds: next ? Math.round((next.detectedAtMs - e) / 1000) : null });
        if (e - s.start < horizon) { stats.insufficientHistory++; continue; }
        stats.eligibleEpisodes++;
        if (times.some(t => t < e && t >= e - horizon)) stats.preceded++;
      }
    }
    console.log(stats);
  } finally {
    db.close();
    await output.destroy();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
