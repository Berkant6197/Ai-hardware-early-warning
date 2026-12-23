import { TelemetrySnapshot } from '../telemetry/entities/telemetry-snapshot.entity';

const MINUTE_MS = 60_000;
const GROWTH_MINUTES = 5;
const CONFIRMATION_MINUTES = 5;
const OBSERVATION_MINUTES = GROWTH_MINUTES + CONFIRMATION_MINUTES;
export const MEMORY_OBSERVATION_MS = OBSERVATION_MINUTES * MINUTE_MS;
export const MEMORY_WARNING_PCT = 72;
const PROCESS_STARTUP_GRACE_MS = 5 * MINUTE_MS;

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

interface RecordedProcess {
  pid: number;
  name: string;
  memory_percent: number;
  started_at_ms?: number | null;
}

export function getRecordedProcesses(sample: TelemetrySnapshot): RecordedProcess[] {
  try {
    const raw = JSON.parse(sample.rawPayloadJson);
    return (raw.top_processes ?? []).filter((p: RecordedProcess) =>
      p && Number.isFinite(p.pid) && typeof p.name === 'string' && Number.isFinite(p.memory_percent) &&
      p.memory_percent >= 0,
    );
  } catch {
    return [];
  }
}

/** The initial rise and its confirmation must belong to the same process. */
export function sustainedProcessMemoryGrowth(window: TelemetrySnapshot[]) {
  if (!window.length) return null;
  const last = window[window.length - 1];
  const end = Number(last.timestampMs) + 1;
  const buckets = Array.from({ length: OBSERVATION_MINUTES }, () => [] as TelemetrySnapshot[]);
  for (const sample of window) {
    const age = end - Number(sample.timestampMs);
    if (age > 0 && age <= MEMORY_OBSERVATION_MS) {
      buckets[OBSERVATION_MINUTES - Math.ceil(age / MINUTE_MS)].push(sample);
    }
  }
  if (buckets.some((bucket) => bucket.length < 3)) return null;
  const initial = buckets[GROWTH_MINUTES - 1];
  if (initial[initial.length - 1].ramUsagePct < MEMORY_WARNING_PCT) return null;
  const ram = buckets.map((bucket) => median(bucket.map((sample) => sample.ramUsagePct)));
  if (!ram.slice(1).every((value, index) => value - ram[index] >= 0.5)) return null;

  for (const process of getRecordedProcesses(last)) {
    const startedAtMs = process.started_at_ms;
    const hasStartTime = typeof startedAtMs === 'number' && Number.isFinite(startedAtMs) && startedAtMs > 0;
    if (hasStartTime && end - MEMORY_OBSERVATION_MS < startedAtMs + PROCESS_STARTUP_GRACE_MS) continue;

    const memory = buckets.map((bucket) => bucket.flatMap((sample) =>
      getRecordedProcesses(sample).filter((p) => p.pid === process.pid && p.name === process.name &&
        (!hasStartTime || p.started_at_ms === startedAtMs))
        .map((p) => p.memory_percent),
    ));
    // Missing from the top-process list is unknown, rather than zero memory usage.
    if (memory.some((values, index) => values.length < buckets[index].length * 0.8)) continue;
    const medians = memory.map(median);
    if (medians.slice(1).every((value, index) => value - medians[index] >= 0.5)) {
      return { processId: process.pid, processName: process.name, processStartedAtMs: hasStartTime ? startedAtMs : null,
        minuteRamMedians: ram,
        minuteProcessMedians: medians, observationMinutes: OBSERVATION_MINUTES };
    }
  }
  return null;
}
