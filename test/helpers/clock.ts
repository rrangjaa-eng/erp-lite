import type { Clock } from "../../src/time";

export function fixedClock(iso: string): Clock {
  const ms = Date.parse(iso);
  return { now: () => new Date(ms) };
}
