import { describe, expect, it } from "vitest";
import { MAX_WON } from "../../src/limits";
import { bp, MoneyError, sumWon, won } from "../../src/money";
import { computeTax, type TaxParams, type TaxRule } from "../../src/money/tax";
import { roundFraction } from "../../src/money/round";

type Of<M extends TaxRule> = Extract<TaxParams, { method: M }>;
/** 세율은 글자로 고정한다(설정의 기본값을 따라가지 않게). */
const vat: Of<"vat_added"> = { method: "vat_added", rate: bp(1000), unit: 1, mode: "round" };
const borne: Of<"company_borne"> = {
  method: "company_borne",
  rate: bp(2200),
  unit: 10,
  mode: "floor",
  calc: "gross_up",
  exemptPerPerson: won(50_000),
};
const withholding = (rate: number, unit: 1 | 10 = 10, minimum = 0): Of<"withholding"> => ({
  method: "withholding",
  rate: bp(rate),
  unit,
  mode: "floor",
  minimum: won(minimum),
});
const R: { [M in TaxRule]: Of<M> } = {
  none: { method: "none" },
  vat_added: vat,
  withholding: withholding(330),
  company_borne: borne,
};
const flat: Of<"company_borne"> = { ...borne, calc: "flat" };

function tax(rule: TaxRule, supply: number, recipients = 1, params: TaxParams = R[rule]) {
  return computeTax({ supply: won(supply), recipients }, params);
}

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof MoneyError) return e.code;
    throw e;
  }
  return "no error";
}

describe("won / bp", () => {
  it("범위 안은 통과", () => {
    expect(won(0)).toBe(0);
    expect(won(1e15)).toBe(1e15);
    expect(bp(0)).toBe(0);
    expect(bp(9999)).toBe(9999);
  });
  it.each([
    [-1, "WON_NEGATIVE"],
    [1.5, "WON_NOT_INTEGER"],
    [NaN, "WON_NOT_INTEGER"],
    [Infinity, "WON_NOT_INTEGER"],
    [1e15 + 1, "WON_TOO_LARGE"],
  ])("won(%s) → %s", (x, expected) => {
    expect(code(() => won(x))).toBe(expected);
  });
  it.each([10000, -1, 3.3, NaN])("bp(%s) 거부", (x) => {
    expect(code(() => bp(x))).toBe("BP_INVALID");
  });
});

describe("roundFraction", () => {
  // [분자, 분모, 단위, floor, round, ceil]
  it.each([
    [0n, 1n, 1, 0n, 0n, 0n],
    [24n, 10n, 1, 2n, 2n, 3n],
    [25n, 10n, 1, 2n, 3n, 3n],
    [30n, 10n, 1, 3n, 3n, 3n],
    [0n, 1n, 10, 0n, 0n, 0n],
    [149n, 10n, 10, 10n, 10n, 20n],
    [15n, 1n, 10, 10n, 20n, 20n],
    [20n, 1n, 10, 20n, 20n, 20n],
  ] as const)("%s/%s 단위 %s", (num, den, unit, floor, round, ceil) => {
    expect(roundFraction(num, den, unit, "floor")).toBe(floor);
    expect(roundFraction(num, den, unit, "round")).toBe(round);
    expect(roundFraction(num, den, unit, "ceil")).toBe(ceil);
  });
});

describe("computeTax", () => {
  it.each(["none", "vat_added", "withholding", "company_borne"] as const)(
    "%s: 공급가 0·1·상한",
    (rule) => {
      expect(tax(rule, 0).payable).toBe(0);
      expect(() => tax(rule, 1)).not.toThrow();
      if (rule === "vat_added") expect(code(() => tax(rule, MAX_WON))).toBe("WON_TOO_LARGE");
      else expect(() => tax(rule, MAX_WON)).not.toThrow();
    },
  );

  it("없음: 세금 0, 지급액 = 공급가", () => {
    expect(tax("none", 1_000_000)).toMatchObject({
      vat: 0,
      withholding: 0,
      companyBorne: 0,
      payable: 1_000_000,
    });
  });

  it("부가세 가산 10%", () => {
    expect(tax("vat_added", 1_000_000)).toMatchObject({ vat: 100_000, payable: 1_100_000 });
  });
  it("부가세 0.5원은 올림", () => {
    expect(tax("vat_added", 5).vat).toBe(1);
  });

  it.each([
    [100_000, 3_300],
    [1_000_300, 33_000],
  ])("원천징수 3.3%%: %i → %i", (supply, expected) => {
    expect(tax("withholding", supply)).toMatchObject({
      withholding: expected,
      payable: supply - expected,
    });
  });
  it("원천징수 8.8% 10원 절사: 부동소수 오차 없음", () => {
    expect(tax("withholding", 712_500, 1, withholding(880)).withholding).toBe(62_700);
  });
  it("최소 징수액 미만이면 0", () => {
    const r = tax("withholding", 1_000_000, 1, withholding(330, 10, 100_000));
    expect(r).toMatchObject({ withholding: 0, payable: 1_000_000 });
  });
  it("최소 징수액과 같으면 징수", () => {
    expect(tax("withholding", 1_000_000, 1, withholding(330, 10, 33_000)).withholding).toBe(33_000);
  });

  it.each([
    [1, 100_000, 28_200],
    [1, 39_000, 0],
    [1, 39_010, 11_000],
    [1, 45_000, 12_690],
    [1, 0, 0],
    [1, 150_000, 42_300],
    [5, 195_000, 0],
    [5, 195_005, 55_000],
    [3, 120_060, 33_840],
    [3, 117_000, 0],
    [3, 117_003, 33_000],
    [3, 117_001, 11_000],
    [3, 120_061, 33_840],
    [3, 2, 0],
  ])("회사 대납 역산 %i명 %i → %i", (n, supply, expected) => {
    expect(tax("company_borne", supply, n)).toMatchObject({
      companyBorne: expected,
      payable: supply,
      vat: 0,
      withholding: 0,
    });
  });

  it.each([
    [3, 120_135, 26_400],
    [1, 39_000, 0],
    [1, 39_010, 8_580],
    [1, 100_000, 22_000],
  ])("회사 대납 정액 %i명 %i → %i", (n, supply, expected) => {
    expect(tax("company_borne", supply, n, flat).companyBorne).toBe(expected);
  });

  it("아주 큰 인원도 반복 없이 셈한다", () => {
    const n = 2_147_483_647;
    expect(tax("company_borne", 40_020 * n, n).companyBorne).toBe(11_280 * n);
  });

  it("공급가 1조", () => {
    const trillion = 1_000_000_000_000;
    expect(tax("vat_added", trillion)).toMatchObject({
      vat: 100_000_000_000,
      payable: 1_100_000_000_000,
    });
    expect(tax("withholding", trillion)).toMatchObject({
      withholding: 33_000_000_000,
      payable: 967_000_000_000,
    });
    // 1조 × 22/78 = 282,051,282,051.28… → 10원 미만 버림
    expect(tax("company_borne", trillion).companyBorne).toBe(282_051_282_050);
  });

  it.each([0, -1, 1.5, NaN, 2_147_483_648])("인원 %s 거부", (n) => {
    expect(code(() => tax("company_borne", 1000, n))).toBe("RECIPIENTS_INVALID");
  });

  it("부가세를 더해 상한을 넘으면 거부", () => {
    expect(code(() => tax("vat_added", 1e15))).toBe("WON_TOO_LARGE");
  });

  it("근거식", () => {
    expect(tax("vat_added", 1_000_000).formula).toContain("1,100,000원");
    const w = tax("withholding", 1_000_300).formula;
    expect(w).toContain("1,000,300원 × 3.3% = 33,009.9원");
    expect(w).toContain("10원 미만 버림 33,000원");
    expect(w).toContain("967,300");
    const c = tax("company_borne", 117_001, 3).formula;
    expect(c).toContain("39,001원 × 22% ÷ 78%");
    expect(c).toContain("1명");
    expect(c).toContain("면제");
    expect(c).toContain("11,000원");
    expect(tax("withholding", 1_000_000, 1, withholding(330, 10, 100_000)).formula).toContain(
      "최소 징수액",
    );
    expect(tax("none", 500).formula).toContain("500원");
  });
});

describe("합계", () => {
  const MAX = BigInt(MAX_WON);

  it("저장된 금액을 상한 없는 정수로 더한다", () => {
    expect(sumWon([])).toBe(0n);
    expect(sumWon([0, -0])).toBe(0n);
    expect(sumWon([33_000, 0, 967_000])).toBe(1_000_000n);
    expect(sumWon([MAX_WON])).toBe(MAX);
  });

  it("건별 상한 금액을 여러 번 더해도 거부하지 않고 정확하다", () => {
    expect(sumWon([MAX_WON, 1])).toBe(MAX + 1n);
    expect(sumWon([MAX_WON, MAX_WON])).toBe(2n * MAX);
    expect(sumWon(Array<number>(100_001).fill(MAX_WON - 1))).toBe(100_001n * (MAX - 1n));
  });

  it("더하는 건 하나하나는 건별 금액이어야 한다", () => {
    expect(() => sumWon([MAX_WON + 1])).toThrow("WON_TOO_LARGE");
    expect(() => sumWon([1.5, 1.5])).toThrow("WON_NOT_INTEGER");
    expect(() => sumWon([-1, 2])).toThrow("WON_NEGATIVE");
  });
});
