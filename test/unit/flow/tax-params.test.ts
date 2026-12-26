import { describe, expect, it } from "vitest";
import { parseTaxParams, rateDateOf } from "../../../src/flow/tax-params";

const rule = { rate: 330, unit: 10, mode: "floor", minimum: 0 };
const parse = (over: Record<string, unknown>) => () =>
  parseTaxParams("withholding", { ...rule, ...over });

describe("세금 방식별 값", () => {
  it.each([0, 9999])("rate %s 됨", (rate) => {
    expect(parse({ rate })()).toMatchObject({ method: "withholding", rate });
  });
  it.each([-1, 10000, 1.5])("rate %s 거부", (rate) => {
    expect(parse({ rate })).toThrow("SETTING_INVALID");
  });
  it.each([1, 10])("unit %s 됨", (unit) => {
    expect(parse({ unit })).not.toThrow();
  });
  it.each([0, 5, 100])("unit %s 거부", (unit) => {
    expect(parse({ unit })).toThrow("SETTING_INVALID");
  });
  it("방식에 필요한 값이 없으면 거부", () => {
    expect(parse({ minimum: undefined })).toThrow("SETTING_INVALID");
    expect(() => parseTaxParams("company_borne", rule)).toThrow("SETTING_INVALID");
    expect(parseTaxParams("none", {})).toEqual({ method: "none" });
  });
});

describe("세율 기준일", () => {
  const dates = { evidenceDate: "2026-12-01", payDate: "2027-01-02" };
  it("부가세는 증빙일, 나머지는 지급일", () => {
    expect(rateDateOf("vat_added", dates)).toBe("2026-12-01");
    for (const method of ["none", "withholding", "company_borne"] as const) {
      expect(rateDateOf(method, dates)).toBe("2027-01-02");
    }
  });
});
