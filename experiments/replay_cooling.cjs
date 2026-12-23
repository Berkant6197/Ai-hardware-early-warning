// Read a fixed copy of the collector database. Only anonymous counts and comparisons are printed.
const fs = require('node:fs');
const path = require('node:path');
const backend = require('node:module').createRequire(path.resolve(__dirname, '../backend/package.json'));
backend('reflect-metadata');
const { DataSource } = backend('typeorm');
const { TelemetrySnapshot } = backend('./dist/telemetry/entities/telemetry-snapshot.entity');
const { CoolingWindow } = backend('./dist/analysis/entities/cooling-window.entity');
const { TelemetryService } = backend('./dist/telemetry/telemetry.service');
const { COOLING_INTERVAL } = backend('./dist/analysis/cooling-profile');

async function main() {
  const file = process.argv[2] || path.join(__dirname, '../backend/data/live-test/telemetry.sqlite');
  const source = await new DataSource({ type: 'sqljs', autoSave: false, synchronize: false,
    database: fs.readFileSync(file), entities: [TelemetrySnapshot] }).initialize();
  const scratch = await new DataSource({ type: 'sqljs', synchronize: true, entities: [CoolingWindow] }).initialize();
  try {
    const [check] = await source.query('PRAGMA quick_check');
    if (check.quick_check !== 'ok') throw new Error('Incomplete database image');
    const samples = source.getRepository(TelemetrySnapshot);
    const windows = scratch.getRepository(CoolingWindow);
    const service = new TelemetryService(samples, null, null, windows, null, null, null);
    const latest = await samples.findOne({ where: {}, order: { timestampMs: 'DESC' } });
    if (!latest) throw new Error('No samples');
    const end = Math.floor(Number(latest.timestampMs) / COOLING_INTERVAL) * COOLING_INTERVAL;
    const hour = 3600000;
    const host = latest.host;
    let sampleCount = 0;
    // Past the first day, only fragments around incidents remain. Do not learn from those.
    for (let time = end - 24 * hour; time < end; time += hour) {
      sampleCount += await samples.countBy({ host, timestampMs: backend('typeorm').Between(time, time + hour - 1) });
      await service.updateCooling(host, time, time + hour);
    }
    const rows = await windows.find();
    const parts = rows.flatMap(w => w.points.map(p => p.part));
    const profile = await service.getCoolingProfile(host, end);
    console.log(JSON.stringify({ end: new Date(end), sampleCount, windows: rows.length,
      cpu: parts.filter(p => p === 'CPU').length, gpu: parts.filter(p => p === 'GPU').length,
      profile: profile.map(p => p.text) }, null, 2));
  } finally {
    await scratch.destroy();
    await source.destroy();
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
