import type { RoundMode, RoundUnit } from "./round";
import type { Bp } from "./types";

const MODE_TEXT: Record<RoundMode, string> = { floor: "버림", round: "반올림", ceil: "올림" };

export const wonText = (x: number | bigint): string => `${x.toLocaleString("en-US")}원`;

export const rateText = (rate: Bp | number): string => `${rate / 100}%`;

export const roundText = (unit: RoundUnit, mode: RoundMode): string =>
  `${unit}원 미만 ${MODE_TEXT[mode]}`;

/** 끝처리 전 값. 소수 둘째 자리 뒤는 … 로 줄인다. */
export function exactText(num: bigint, den: bigint): string {
  const scaled = (num * 100n) / den;
  const fraction = String(scaled % 100n)
    .padStart(2, "0")
    .replace(/0+$/, "");
  const more = (num * 100n) % den === 0n ? "" : "…";
  return `${(scaled / 100n).toLocaleString("en-US")}${fraction ? `.${fraction}` : ""}${more}원`;
}
