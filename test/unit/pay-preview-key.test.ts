import { describe, expect, it } from "vitest";
import { checkFor, validCheck } from "../../app/pay/preview-check";

describe("지급 전 확인은 물어본 그 건들·그 지급일에만 유효", () => {
  const answer = checkFor([1, 2], "2026-12-24", []);

  it("고른 건과 지급일이 같으면 순서가 달라도 유효", () => {
    expect(validCheck(answer, [1, 2], "2026-12-24")).toBe(answer);
    expect(validCheck(answer, [2, 1], "2026-12-24")).toBe(answer);
  });

  it.each([
    ["고른 것에서 뺀 뒤", [1], "2026-12-24"],
    ["더 고른 뒤", [1, 2, 3], "2026-12-24"],
    ["다 뺀 뒤", [], "2026-12-24"],
    ["다른 건으로 바꾼 뒤", [1, 3], "2026-12-24"],
    ["지급일을 바꾼 뒤", [1, 2], "2026-12-23"],
    ["지급일을 지운 뒤", [1, 2], ""],
  ])("%s 늦게 온 답은 버린다", (_when, ids, payDate) => {
    expect(validCheck(answer, ids, payDate)).toBeNull();
  });

  it("확인한 적이 없으면 없다", () => {
    expect(validCheck(null, [1], "2026-12-24")).toBeNull();
  });
});
