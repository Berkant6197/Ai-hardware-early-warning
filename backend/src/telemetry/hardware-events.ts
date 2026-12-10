import { Between, IsNull, Repository } from 'typeorm';
import { HardwareErrorEvent } from './entities/hardware-error-event.entity';

export async function findHardwareEventsInWindow(
  repository: Repository<HardwareErrorEvent>,
  host: string,
  startMs: number,
  endMs: number,
) {
  const events = await repository.find({
    where: [
      { host, occurredAtMs: Between(startMs, endMs - 1) },
      { host, occurredAtMs: IsNull() },
    ],
  });
  return events
    .map((event) => ({ event, time: event.occurredAtMs ?? Date.parse(event.occurredAtIso) }))
    .filter(({ time }) => time >= startMs && time < endMs)
    .sort((a, b) => Number(b.time) - Number(a.time))
    .map(({ event }) => event);
}
