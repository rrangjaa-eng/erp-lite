import { describe, expect, it } from "vitest";
import { docNoText } from "../../../src/flow/doc-no";

describe("문서 번호 글자", () => {
  it.each([
    [2026, 1, "EX-26-0001"],
    [2026, 9999, "EX-26-9999"],
    [2026, 10000, "EX-26-10000"],
    [2100, 7, "EX-00-0007"],
  ])("%i 년 %i 번은 %s", (year, seq, text) => {
    expect(docNoText(year, seq)).toBe(text);
  });

  it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])("seq %p 는 거부", (seq) => {
    expect(() => docNoText(2026, seq)).toThrow(RangeError);
  });
});
