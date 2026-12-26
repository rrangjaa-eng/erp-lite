import { describe, expect, it } from "vitest";
import {
  assertPayDate,
  cancelPaymentInput,
  expenseInput,
  hasText,
  rejectInput,
  sendBackInput,
  trimText,
  parseInput,
  payInput,
  payManyInput,
  payPreviewInput,
} from "../../../src/flow/input";
import { MAX_WON } from "../../../src/limits";
import { BLANK_SAMPLES, TEXT_SAMPLES } from "../../helpers/blank";
import { fixedClock } from "../../helpers/clock";

const valid = {
  title: "강의료",
  payeeName: "홍길동",
  payeeBank: "국민은행",
  payeeAccountNo: "123456789012",
  payeeAccountHolder: "홍길동",
  supplyKrw: "1000000",
  taxKindId: "3",
  categoryId: 1,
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

describe("지급일", () => {
  // 제출 2026-12-20 23:30 KST, 오늘 2026-12-24 KST
  const submittedAt = fixedClock("2026-12-20T14:30:00Z").now();
  const today = fixedClock("2026-12-23T15:00:00Z");
  const check = (payDate: string) => () => assertPayDate(payDate, submittedAt, today);

  it.each(["2026-12-20", "2026-12-24"])("%s 는 통과", (payDate) => {
    expect(check(payDate)).not.toThrow();
  });

  it.each(["2026-12-19", "2026-12-25"])("%s 는 지급일 오류", (payDate) => {
    expect(check(payDate)).toThrow("INVALID_INPUT (payDate)");
  });

  it.each([undefined, "", "2026-02-30", "24/12/2026"])("입력 %j 는 거부", (payDate) => {
    expect(() => parseInput(payInput, { expenseId: 1, version: 1, payDate })).toThrow(
      "INVALID_INPUT (payDate)",
    );
  });

  it("여러 건 지급은 1~200건", () => {
    const of = (n: number) => () =>
      parseInput(payManyInput, {
        items: Array.from({ length: n }, () => ({ expenseId: 1, version: 1, expected })),
        payDate: "2026-12-24",
      });
    expect(of(200)).not.toThrow();
    expect(of(0)).toThrow("INVALID_INPUT (items)");
    expect(of(201)).toThrow("INVALID_INPUT (items)");
  });
});

const expected = {
  round: 1,
  payDate: "2026-12-24",
  taxKindId: 3,
  validFrom: "2026-01-01",
  vat: 0,
  withholding: 33_000,
  companyBorne: 0,
  payable: 967_000,
};

describe("지급 예상값", () => {
  const pay = (over: object) => () =>
    parseInput(payInput, {
      expenseId: 1,
      version: 1,
      payDate: "2026-12-24",
      expected: { ...expected, ...over },
    });

  it.each(["vat", "withholding", "companyBorne", "payable"] as const)(
    "%s 는 0 과 MAX_WON 은 통과, 그 밖은 거부",
    (key) => {
      expect(pay({ [key]: 0 })).not.toThrow();
      expect(pay({ [key]: MAX_WON })).not.toThrow();
      for (const bad of [-1, MAX_WON + 1, 1.5, "1,000", "", undefined]) {
        expect(pay({ [key]: bad })).toThrow("INVALID_INPUT (expected)");
      }
    },
  );

  it.each([0, -1, 2_147_483_648, 1.5])("round·taxKindId %p 는 거부", (bad) => {
    expect(pay({ round: bad })).toThrow("INVALID_INPUT (expected)");
    expect(pay({ taxKindId: bad })).toThrow("INVALID_INPUT (expected)");
  });

  it.each(["", "2026-02-30", undefined])("날짜 %j 는 거부", (bad) => {
    expect(pay({ validFrom: bad })).toThrow("INVALID_INPUT (expected)");
    expect(pay({ payDate: bad })).toThrow("INVALID_INPUT (expected)");
  });

  it("미리보기는 1~200건", () => {
    const of = (expenseIds: unknown) => () =>
      parseInput(payPreviewInput, { expenseIds, payDate: "2026-12-24" });
    expect(of([1])).not.toThrow();
    expect(of(Array(200).fill(1))).not.toThrow();
    for (const bad of [[], Array(201).fill(1), [0], [-1], [1.5], [2_147_483_648]]) {
      expect(of(bad)).toThrow("INVALID_INPUT (expenseIds)");
    }
  });
});

describe("지출결의 입력", () => {
  it("숫자 글자를 정수 원으로 바꾼다", () => {
    expect(parseInput(expenseInput, valid).supplyKrw).toBe(1_000_000);
    expect(parseInput(expenseInput, { ...valid, supplyKrw: 0 }).supplyKrw).toBe(0);
  });

  it.each([
    ["title", "  "],
    ["payeeName", undefined],
    ["payeeBank", ""],
    ["payeeAccountNo", undefined],
    ["payeeAccountNo", "12345"],
    ["payeeAccountNo", "123456789012345678901"],
    ["payeeAccountNo", "123-456-789012"],
    ["payeeAccountNo", 123456789012],
    ["payeeAccountHolder", "  "],
    ["supplyKrw", ""],
    ["supplyKrw", -1],
    ["supplyKrw", 1.5],
    ["supplyKrw", "1,000"],
    ["supplyKrw", "1e3"],
    ["supplyKrw", 1_000_000_000_000_001],
    ["supplyKrw", undefined],
    ["taxKindId", 0],
    ["taxKindId", undefined],
    ["categoryId", "a"],
    ["categoryId", undefined],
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

describe("사유의 빈 값", () => {
  it.each(BLANK_SAMPLES)("%j 는 빈 값이고 다듬으면 남는 게 없다", (blank) => {
    expect(hasText(blank)).toBe(false);
    expect(parseInput(rejectInput, { expenseId: 1, version: 1, comment: blank }).comment).toBe("");
    expect(parseInput(sendBackInput, { expenseId: 1, version: 1, reason: blank }).reason).toBe("");
    expect(parseInput(cancelPaymentInput, { expenseId: 1, version: 1, reason: blank }).reason).toBe("");
  });

  it.each(TEXT_SAMPLES)("%j 는 글자가 있다", (value) => {
    expect(hasText(value)).toBe(true);
    expect(trimText(value)).not.toBe("");
  });

  it("앞뒤 공백만 떼고 안쪽은 남긴다", () => {
    expect(trimText("\u3000 가 \u00a0나\n")).toBe("가 \u00a0나");
  });
});
