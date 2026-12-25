/**
 * 지급 전 확인(예상액)은 물어본 그 건들·그 지급일에만 유효하다. 답이 늦게 와도 그 사이
 * 고른 것이나 지급일이 바뀌었으면 쓰지 않는다. 화면·확정은 validCheck 를 거친 것만 읽는다.
 */
import type { PreviewItem } from "../../src/flow/pay";

export type Check = { key: string; payDate: string; items: PreviewItem[] };

const keyOf = (ids: number[], payDate: string) =>
  JSON.stringify([payDate, [...ids].sort((a, b) => a - b)]);

export const checkFor = (ids: number[], payDate: string, items: PreviewItem[]): Check => ({
  key: keyOf(ids, payDate),
  payDate,
  items,
});

export const validCheck = (check: Check | null, ids: number[], payDate: string) =>
  check && check.key === keyOf(ids, payDate) ? check : null;
