import { TelemetrySnapshot } from '../telemetry/entities/telemetry-snapshot.entity';

export const MAX_SAMPLE_GAP_MS = 15_000;
export const CONFIRMATION_SAMPLES = 3;

export type WorkloadState = 'IDLE' | 'ACTIVE' | 'UNDER_LOAD' | 'TRANSITION' | 'INSUFFICIENT_DATA';

function usageBand(percent: number) {
  if (percent >= 65) return 'high';
  return percent < 25 ? 'low' : 'medium';
}

export function workloadProfile(sample: TelemetrySnapshot) {
  const cpu = usageBand(sample.cpuUsagePct);
  const gpu = sample.gpuLoadPct === null ? 'unavailable' : usageBand(sample.gpuLoadPct);
  const disk = sample.diskReadMbS + sample.diskWriteMbS >= 120 ? 'high' : 'low';
  return { cpu, gpu, disk };
}

export function isUnderLoad(sample: TelemetrySnapshot) {
  return Object.values(workloadProfile(sample)).includes('high');
}

export function describeWorkload(window: TelemetrySnapshot[]): WorkloadState {
  if (window.length < CONFIRMATION_SAMPLES) return 'INSUFFICIENT_DATA';

  const recent = window.slice(-(CONFIRMATION_SAMPLES + 1));
  const shifted = recent.slice(1).some((current, index) => {
    const previous = recent[index];
    const gpuChanged = current.gpuLoadPct !== null && previous.gpuLoadPct !== null &&
      Math.abs(current.gpuLoadPct - previous.gpuLoadPct) >= 25;
    const diskChanged = Math.abs(
      (current.diskReadMbS + current.diskWriteMbS) -
      (previous.diskReadMbS + previous.diskWriteMbS),
    ) >= 120;
    return Math.abs(current.cpuUsagePct - previous.cpuUsagePct) >= 25 || gpuChanged || diskChanged;
  });
  if (shifted) return 'TRANSITION';

  const sample = recent[recent.length - 1];
  if (isUnderLoad(sample)) return 'UNDER_LOAD';
  const { cpu, gpu } = workloadProfile(sample);
  return cpu === 'low' && gpu !== 'medium' ? 'IDLE' : 'ACTIVE';
}

export function sameWorkload(left: TelemetrySnapshot, right: TelemetrySnapshot) {
  const a = workloadProfile(left);
  const b = workloadProfile(right);
  return a.cpu === b.cpu && a.gpu === b.gpu && a.disk === b.disk && left.gpuName === right.gpuName;
}
