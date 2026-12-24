import { describe, expect, it } from "vitest";
import { expenseInput, parseInput } from "../../../src/flow/input";

const valid = {
  title: "강의료",
  payeeName: "홍길동",
  supplyKrw: "1000000",
  taxRule: "withholding",
  recipientCount: 1,
  evidenceDate: "2026-12-01",
};

const field = (raw: unknown) => {
  try {
    parseInput(expenseInput, raw);
  } catch (e) {
    return (e as { code: string; field?: string }).field;
  }
  return "통과";
};

describe("지출결의 입력", () => {
  it("숫자 글자를 정수 원으로 바꾼다", () => {
    expect(parseInput(expenseInput, valid).supplyKrw).toBe(1_000_000);
    expect(parseInput(expenseInput, { ...valid, supplyKrw: 0 }).supplyKrw).toBe(0);
  });

  it.each([
    ["title", "  "],
    ["payeeName", undefined],
    ["supplyKrw", ""],
    ["supplyKrw", -1],
    ["supplyKrw", 1.5],
    ["supplyKrw", "1,000"],
    ["supplyKrw", "1e3"],
    ["supplyKrw", 1_000_000_000_000_001],
    ["supplyKrw", undefined],
    ["taxRule", "other"],
    ["recipientCount", 0],
    ["recipientCount", ""],
    ["recipientCount", undefined],
    ["recipientCount", 2_147_483_648],
    ["evidenceDate", "2026-02-30"],
    ["evidenceDate", "12/01/2026"],
  ])("%s = %j 는 거부", (key, value) => {
    expect(field({ ...valid, [key]: value })).toBe(key);
  });
});
