import { Repository } from 'typeorm';
import { TelemetrySnapshot } from './entities/telemetry-snapshot.entity';

export const LIVE_TELEMETRY_MAX_AGE_MS = 60_000;

export function findLatestSnapshot(
  repository: Repository<TelemetrySnapshot>,
  host?: string,
) {
  return repository.findOne({
    where: host ? { host } : {},
    order: { timestampMs: 'DESC', id: 'DESC' },
  });
}

export function isLiveTelemetry(timestampMs: number, nowMs = Date.now()) {
  const ageMs = nowMs - Number(timestampMs);
  return ageMs >= -5_000 && ageMs <= LIVE_TELEMETRY_MAX_AGE_MS;
}
