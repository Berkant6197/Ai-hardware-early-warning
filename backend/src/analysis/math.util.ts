/** Statistical and time-series helper functions for multivariate telemetry analysis. */

export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

export function meanStd(values: number[]): { mean: number; std: number } {
  if (values.length === 0) return { mean: 0, std: 0 };
  const mean = values.reduce((acc, v) => acc + v, 0) / values.length;
  const variance =
    values.reduce((acc, v) => acc + (v - mean) ** 2, 0) / values.length;
  return { mean, std: Math.sqrt(variance) };
}

export function linearSlopePerMin(
  points: Array<{ tMs: number; val: number }>,
): number | null {
  if (points.length < 3) return null;
  const t0 = points[0].tMs;
  const xs = points.map((p) => (p.tMs - t0) / 60_000);
  const ys = points.map((p) => p.val);
  const n = xs.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;

  let num = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    num += dx * (ys[i] - meanY);
    den += dx * dx;
  }
  if (Math.abs(den) < 1e-9) return 0;
  return round3(num / den);
}

export function pearsonCorrelation(xs: number[], ys: number[]): number | null {
  if (xs.length < 4 || xs.length !== ys.length) return null;
  const n = xs.length;
  const meanX = xs.reduce((a, b) => a + b, 0) / n;
  const meanY = ys.reduce((a, b) => a + b, 0) / n;

  let num = 0;
  let denX = 0;
  let denY = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - meanX;
    const dy = ys[i] - meanY;
    num += dx * dy;
    denX += dx * dx;
    denY += dy * dy;
  }
  const denom = Math.sqrt(denX * denY);
  if (denom < 1e-9) return null;
  return round3(Math.max(-1, Math.min(1, num / denom)));
}

export interface ParsedExtras {
  gpuClockMhz: number | null;
  gpuFanRpm: number | null;
  gpuMemoryUtilPct: number | null;
  swapPct: number;
  readIops: number;
  writeIops: number;
}

export function parseRawExtras(rawPayloadJson: string | null | undefined): ParsedExtras {
  if (!rawPayloadJson) {
    return {
      gpuClockMhz: null,
      gpuFanRpm: null,
      gpuMemoryUtilPct: null,
      swapPct: 0,
      readIops: 0,
      writeIops: 0,
    };
  }
  try {
    const raw = JSON.parse(rawPayloadJson);
    const gpu0 = Array.isArray(raw?.gpu) && raw.gpu.length > 0 ? raw.gpu[0] : null;
    return {
      gpuClockMhz:
        typeof gpu0?.clock_graphics_mhz === 'number' ? gpu0.clock_graphics_mhz : null,
      gpuFanRpm: Number.isFinite(gpu0?.fan_speed_rpm) && gpu0.fan_speed_rpm >= 0
        ? gpu0.fan_speed_rpm : null,
      gpuMemoryUtilPct:
        typeof gpu0?.memory_util_percent === 'number' ? gpu0.memory_util_percent : null,
      swapPct: typeof raw?.ram?.swap_percent === 'number' ? raw.ram.swap_percent : 0,
      readIops:
        typeof raw?.disk?.io_stats?.read_iops === 'number'
          ? raw.disk.io_stats.read_iops
          : 0,
      writeIops:
        typeof raw?.disk?.io_stats?.write_iops === 'number'
          ? raw.disk.io_stats.write_iops
          : 0,
    };
  } catch {
    return {
      gpuClockMhz: null,
      gpuFanRpm: null,
      gpuMemoryUtilPct: null,
      swapPct: 0,
      readIops: 0,
      writeIops: 0,
    };
  }
}
