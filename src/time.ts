export type Clock = { now(): Date };

export const systemClock: Clock = { now: () => new Date() };

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 한국은 서머타임이 없어 UTC+9 더하기로 충분하다. 서버 시간대에 기대지 않는다. */
export function todayKst(clock: Clock): string {
  return new Date(clock.now().getTime() + KST_OFFSET_MS).toISOString().slice(0, 10);
}
