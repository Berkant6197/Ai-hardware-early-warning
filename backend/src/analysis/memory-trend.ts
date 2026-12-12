import { TelemetrySnapshot } from '../telemetry/entities/telemetry-snapshot.entity';

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export function getRecordedProcesses(sample: TelemetrySnapshot): Array<{ pid: number; name: string; memory_percent: number }> {
  try {
    const raw = JSON.parse(sample.rawPayloadJson);
    return (raw.top_processes ?? []).filter((p: any) =>
      p && Number.isFinite(p.pid) && typeof p.name === 'string' && Number.isFinite(p.memory_percent) &&
      p.memory_percent >= 0,
    );
  } catch {
    return [];
  }
}

/** Require growth throughout five minute buckets, including the most recent minute. */
export function sustainedProcessMemoryGrowth(window: TelemetrySnapshot[]) {
  if (!window.length) return null;
  const last = window[window.length - 1];
  const end = Number(last.timestampMs) + 1;
  const buckets = Array.from({ length: 5 }, (_, index) => window.filter((sample) => {
    const age = end - Number(sample.timestampMs);
    return age > (4 - index) * 60_000 && age <= (5 - index) * 60_000;
  }));
  if (buckets.some((bucket) => bucket.length < 3)) return null;
  const ram = buckets.map((bucket) => median(bucket.map((sample) => sample.ramUsagePct)));
  if (!ram.slice(1).every((value, index) => value - ram[index] >= 0.5)) return null;

  for (const process of getRecordedProcesses(last)) {
    const memory = buckets.map((bucket) => bucket.flatMap((sample) =>
      getRecordedProcesses(sample).filter((p) => p.pid === process.pid && p.name === process.name)
        .map((p) => p.memory_percent),
    ));
    // Missing from the top-process list is unknown, rather than zero memory usage.
    if (memory.some((values, index) => values.length < buckets[index].length * 0.8)) continue;
    const medians = memory.map(median);
    if (medians.slice(1).every((value, index) => value - medians[index] >= 0.5)) {
      return { processId: process.pid, processName: process.name, minuteRamMedians: ram,
        minuteProcessMedians: medians, observationMinutes: 5 };
    }
  }
  return null;
}
