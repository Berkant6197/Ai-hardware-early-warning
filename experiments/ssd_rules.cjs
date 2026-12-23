// Replay diskSummary on equivalent input classes, using only fields present in the trace.
const backend = require('node:module').createRequire(require('node:path').resolve(__dirname, '../backend/package.json'));
backend('reflect-metadata');
const { diskSummary } = backend('./dist/telemetry/reliability.service');
const flags = Array.from({ length: 8 }, (_, mask) => diskSummary({
  model: 'trace', kind: 'SSD', health: 'Unknown',
  mediaErrors: mask & 1 ? 1 : undefined,
  wear: mask & 2 ? 90 : undefined,
  critical: mask & 4 ? 1 : undefined,
}, []).warning);
console.log(JSON.stringify(flags));
