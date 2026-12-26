export type Clock = { now(): Date };

export const systemClock: Clock = { now: () => new Date() };

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;

/** 한국은 서머타임이 없어 UTC+9 더하기로 충분하다. 서버 시간대에 기대지 않는다. */
const isoDate = (ms: number) => new Date(ms).toISOString().slice(0, 10);

export function kstDate(at: Date): string {
  return isoDate(at.getTime() + KST_OFFSET_MS);
}

/** 화면이 받은 글자 시각(ISO)의 한국 날짜. */
export const kstDateOf = (iso: string) => isoDate(Date.parse(iso) + KST_OFFSET_MS);

export function todayKst(clock: Clock): string {
  return kstDate(clock.now());
}

export function addDays(date: string, days: number): string {
  return isoDate(Date.parse(date) + days * 24 * 60 * 60 * 1000);
}

/** days 일 전의 같은 시각에 멈춘 시계. 개발용 데모가 지난 날짜로 낼 때 쓴다. */
export function daysAgo(clock: Clock, days: number): Clock {
  const at = new Date(clock.now().getTime() - days * 24 * 60 * 60 * 1000);
  return { now: () => at };
}

/** at 에서 ms 뒤의 시각. */
export const addMs = (at: Date, ms: number) => new Date(at.getTime() + ms);
