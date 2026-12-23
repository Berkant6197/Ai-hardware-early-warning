import type { Drive } from '../telemetry/entities/diagnostic.entity';
import { weights } from './drive-weights';

export type Reading = {time: number; drive: Drive};
export const valid = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0;

function flag(model: typeof weights.sata, values: Record<string, number>, rule: boolean) {
  const score = model.fields.reduce((s,k,i) => s + values[k]*model.coefficients[i], model.intercept);
  return score + (rule ? Math.log(4) : 0) >= model.threshold;
}

function ata(d: Drive) {
  const x: Record<string,number> = {};
  for (const [k,v] of Object.entries(d.ata ?? {})) if (valid(v)) x['s'+k] = v;
  x.errors = x.s187;
  if (d.model.trim() === 'CT250MX500SSD1' && x.s202 <= 100) x.wear = x.s202;
  return x;
}

export function driveModel(d: Drive, past: Reading[], now: number) {
  if (d.kind !== 'SSD') return null;
  if (d.source === 'NVMe SMART') {
    const raw = { hours:d.hours, wear:d.wear, spare:d.spare, temperature:d.temperature,
      unsafe:d.unsafe, errors:d.mediaErrors, cycles:d.cycles, writes:d.unitsWritten,
      reads:d.unitsRead, busy:d.busy };
    if (!Object.values(raw).every(valid) || !valid(d.critical) || d.critical !== 0) return null;
    const x = Object.fromEntries(Object.entries(raw).map(([k,v]) => [k,Math.log1p(Math.min(v!,1e12))]));
    const warning = raw.errors! > 0 || raw.wear! >= 90;
    return { type:'NVMe', errorGrowth:flag(weights.errors,x,warning), health:flag(weights.health,x,warning) };
  }
  if (d.source !== 'SATA SMART') return null;
  const x = ata(d);
  if (!valid(x.s9) || ![x.s187,x.s5,x.s197].some(valid)) return null;
  const transformed: Record<string,number> = {};
  for (const lag of [0,1,7]) {
    const target = now - lag*86400000;
    const match = lag ? past.filter(p => Math.abs(p.time-target) <= 1800000)
      .sort((a,b) => Math.abs(a.time-target)-Math.abs(b.time-target))[0] : null;
    const old = match ? ata(match.drive) : {};
    for (const key of Object.keys(x)) {
      if (!valid(x[key]) || (lag && !valid(old[key]))) continue;
      const v = x[key] - (lag ? old[key] : 0);
      transformed[(lag ? 'd'+lag+'_' : '')+key] = Math.fround(Math.sign(v)*Math.min(12,Math.log1p(Math.abs(Math.fround(v)))));
    }
  }
  // Same handling of unavailable counters and lags as train_ssd.inputs.
  for (const k of weights.sata.fields) transformed[k] ??= 0;
  const mask = weights.caseFields.reduce((m,k,i) => x[k] > 0 ? m | (1<<i) : m,0);
  transformed.case_signal = weights.caseSignal[mask];
  return { type:'SATA', errorGrowth:false, health:flag(weights.sata,transformed,x.errors>0 || x.wear>=90) };
}
