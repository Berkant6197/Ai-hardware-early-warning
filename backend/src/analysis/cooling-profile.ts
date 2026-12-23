import type { CreateTelemetryDto } from '../telemetry/dto/create-telemetry.dto';
import { round2 } from './math.util';

export const COOLING_INTERVAL = 300_000;
const DAY = 86_400_000;
export const COOLING_HISTORY = 90 * DAY;
export type Part = 'CPU' | 'GPU';
export interface CoolingPoint {
  part: Part;
  device: string;
  watts: number;
  load: number;
  temp: number;
  rpm: number | null;
  control: number | null;
}
type Observation = CoolingPoint & { time: number };

function valid(x: unknown, min: number, max: number): x is number {
  return typeof x === 'number' && Number.isFinite(x) && x >= min && x <= max;
}

export function deviceKey(raw: CreateTelemetryDto, part: Part) {
  const gpu = raw.gpu?.[0];
  const name = part === 'GPU' ? gpu?.name : raw.host_profile?.cpu_model;
  if (typeof name !== 'string' || !name.trim()) return null;
  return JSON.stringify(part === 'GPU' ? [name.trim(), gpu?.id ?? 0] :
    [name.trim(), raw.sensors?.cpu_power_sensor_id, raw.sensors?.cpu_temp_sensor_id]);
}

export function observations(raw: CreateTelemetryDto, time: number,
  fan: { cpuFanRpm: number | null; cpuFanPct: number | null }) {
  const result: Observation[] = [];
  const gpu = raw.gpu?.[0];
  for (const part of ['CPU', 'GPU'] as const) {
    const cpu = part === 'CPU';
    const device = deviceKey(raw, part);
    const watts = cpu ? raw.sensors?.cpu_package_power_w : gpu?.power_draw_w;
    const temp = cpu ? raw.sensors?.cpu_temp_c : gpu?.temperature_c;
    const load = cpu ? raw.cpu?.usage_percent : gpu?.load_percent;
    const rpm = cpu ? fan.cpuFanRpm : gpu?.fan_speed_rpm;
    const control = cpu ? fan.cpuFanPct : gpu?.fan_speed_percent;
    if (!device || !valid(watts, 1, 1500) || !valid(temp, 1, 125) || !valid(load, 0, 100)) continue;
    result.push({ part, time, device, watts, temp, load, rpm: valid(rpm, 0, 30000) ? rpm : null,
      control: valid(control, 0, 100) ? control : null });
  }
  return result;
}

function median(numbers: number[]) {
  const sorted = [...numbers].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return round2((sorted[mid] + sorted[sorted.length - 1 - mid]) / 2);
}

function center(group: CoolingPoint[]): CoolingPoint {
  const optional = (key: 'rpm' | 'control') => {
    const values = group.map(p => p[key]).filter((v): v is number => v !== null);
    return values.length >= group.length * 0.8 ? median(values) : null;
  };
  return { part: group[0].part, device: group[0].device, watts: median(group.map(p => p.watts)),
    load: median(group.map(p => p.load)), temp: median(group.map(p => p.temp)),
    rpm: optional('rpm'), control: optional('control') };
}

// Give each minute equal weight even when the collector changes its sampling rate.
export function summarizeCooling(samples: Observation[], end: number) {
  const points: CoolingPoint[] = [];
  for (const part of ['CPU', 'GPU'] as const) {
    const buckets = new Map<number, Map<number, Observation>>();
    for (const p of samples) {
      if (p.part !== part || p.time < end - COOLING_INTERVAL || p.time >= end) continue;
      const minute = Math.floor(p.time / 60000);
      if (!buckets.has(minute)) buckets.set(minute, new Map());
      buckets.get(minute)!.set(p.time, p);
    }
    const minutes = [...buckets.values()].filter(b => b.size >= 3).map(b => center([...b.values()]));
    if (minutes.length < 4 || [...buckets.values()].some(b =>
      [...b.values()].some(p => p.device !== minutes[0].device))) continue;
    const mid = center(minutes);
    if (mid.load < 20 || mid.watts < 15 || minutes.some(p => p.device !== mid.device ||
        Math.abs(p.watts - mid.watts) > mid.watts * 0.15 || Math.abs(p.load - mid.load) > 15 ||
        Math.abs(p.temp - mid.temp) > 5)) continue;
    points.push(mid);
  }
  return points;
}

// Use daily medians so a single long gaming session cannot dominate the baseline.
function daily(points: Observation[]) {
  const groups = new Map<number, Observation[]>();
  for (const p of points) {
    const day = Math.floor((p.time - 1) / DAY);
    const group = groups.get(day) ?? [];
    group.push(p);
    groups.set(day, group);
  }
  return [...groups.values()].filter(g => g.length >= 2).map(g => center(g));
}

export function compareCooling(history: Observation[], part: Part, device: string | null, end: number) {
  const name = part === 'CPU' ? 'İşlemci' : 'Ekran kartı';
  const points = history.filter(p => p.part === part && p.device === device &&
    p.time <= end && p.time > end - COOLING_HISTORY).sort((a, b) => a.time - b.time);
  const split = Math.floor((end - 1) / DAY) * DAY - 6 * DAY;
  const current = points[points.length - 1];
  if (!current || current.time <= split) {
    return { part, status: 'insufficient', text: name + ' için son hafta karşılaştırılabilir yükte yeterli sıcaklık ve güç ölçümü yok.' };
  }
  const matched = points.filter(p => Math.abs(p.watts - current.watts) <= current.watts * 0.05 &&
    Math.abs(p.load - current.load) <= 10);
  const prior = matched.filter(p => p.time <= split);
  const base = daily(prior).slice(0, 7);
  const recent = daily(matched.filter(p => p.time > split));
  // Four calendar weeks, oldest first. Keep the established 90-day alert policy separate.
  const weeks = Array.from({length:4},(_,i)=>{
    const start=split+(i-3)*7*DAY;
    const days=daily(matched.filter(p=>p.time>start && p.time<=start+7*DAY));
    const value=days.length>=2?center(days):null;
    return {start,end:Math.min(end,start+7*DAY),days:days.length,
      watts:value?.watts??null,temp:value?.temp??null,rpm:value?.rpm??null};
  });
  const first=weeks[0],last=weeks[3];
  const monthDelta=first.temp!=null && first.days>=3 && last.temp!=null?
    round2(last.temp-first.temp):null;
  const weeklyText=weeks.map((w,i)=>w.temp===null?'veri yetersiz':
    w.temp+' °C'+(w.rpm!==null?' ('+w.rpm+' dev/dk)':'')).join(' → ');
  const monthText=weeks.some(w=>w.temp!=null)?
    'Son 4 hafta, eskiden yeniye, yaklaşık '+current.watts+' W düzeyinde: '+weeklyText+'. '+
    (monthDelta===null?'İlk ve son haftayı karşılaştırmak için veri yetersiz.':
      'İlk haftadan son haftaya fark '+(monthDelta>0?'+':'')+monthDelta+' °C.'):'';
  const info = { part, lastWindowMs: current.time, referenceDays: base.length, recentDays: recent.length,
    weeks,monthDelta,monthText };
  if (base.length < 3 || recent.length < 2) {
    return { ...info, status: 'learning', text: `${name} için yaklaşık ${current.watts} W düzeyinde öğrenme sürüyor. Önceki dönemde ${base.length} gün (en az 3), son haftada ${recent.length} gün (en az 2) yeterli veri var. Her gün en az iki benzer beş dakikalık ölçüm gerekiyor. ${monthText}`.trim() };
  }
  const before = center(base);
  const now = center(recent);
  const deltaC = round2(now.temp - before.temp);
  const thresholdC = Math.max(6, round2(3 * median(base.map(p => Math.abs(p.temp - before.temp)))));
  const hotter = (p: CoolingPoint) => p.temp - before.temp >= thresholdC;
  const heat = deltaC >= thresholdC && recent.slice(-2).every(hotter) && hotter(current);
  // Compare measured RPM only where the observed fan control level also matches.
  const fanPoints = matched.filter(p => current.control !== null && current.control >= 30 &&
    p.control !== null && Math.abs(p.control - current.control) <= 5 && p.rpm !== null);
  const oldFan = daily(fanPoints.filter(p => p.time <= split)).slice(0, 7);
  const newFan = daily(fanPoints.filter(p => p.time > split));
  const baselineRpm = oldFan.length >= 3 ? center(oldFan).rpm : null;
  const recentRpm = newFan.length >= 2 ? center(newFan).rpm : null;
  const slower = (rpm: number | null) => baselineRpm !== null && baselineRpm >= 600 &&
    rpm !== null && rpm <= baselineRpm * 0.75;
  const fan = slower(recentRpm) && newFan.slice(-2).every(p => slower(p.rpm)) && slower(current.rpm);
  const lines = [`${name} için benzer yükte son 90 günün ilk ${base.length} uygun gününde ortanca sıcaklık ${before.watts} W gücünde ${before.temp}°C, son haftadaki ${recent.length} uygun günde ${now.watts} W gücünde ${now.temp}°C. Fark ${deltaC > 0 ? '+' : ''}${deltaC}°C.`];
  if(monthText) lines.push(monthText);
  if (before.rpm !== null && now.rpm !== null) lines.push(`Fan önceden ${before.rpm}, son dönemde ${now.rpm} devir/dakika.`);
  if (baselineRpm === null || recentRpm === null || current.rpm === null) {
    lines.push('Aynı fan yüzdesinde devir kaybını değerlendirmek için yeterli eşleşme yok.');
  }
  if (heat) lines.push('Benzer güçte sıcaklık artışı tekrarladı. Oda sıcaklığı, hava akışı ve fan ayarlarını kontrol et.');
  if (fan) lines.push(`Yaklaşık %${current.control} fan ayarında devir ${baselineRpm} seviyesinden ${recentRpm} seviyesine düştü. Fan ayarını ve devir sensörünü kontrol et.`);
  lines.push(heat || fan ? 'Bu bulgu tek başına parça arızasını kanıtlamaz.' : 'Bu koşullarda kalıcı sıcaklık artışı saptanmadı.');
  return { ...info, status: heat || fan ? 'warning' : 'stable', before, now, deltaC, thresholdC,
    baselineRpm, recentRpm, heat, fan, text: lines.join(' ') };
}
