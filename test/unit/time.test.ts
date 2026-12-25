import { describe, expect, it } from "vitest";
import { systemClock, todayKst, kstDateOf } from "../../src/time";
import { fixedClock } from "../helpers/clock";

describe("todayKst", () => {
  it.each([
    ["2026-12-31T14:59:59.999Z", "2026-12-31"],
    ["2026-12-31T15:00:00.000Z", "2027-01-01"],
    ["2028-02-28T15:00:00Z", "2028-02-29"],
    ["2026-12-25T00:00:00+09:00", "2026-12-25"],
  ])("%s → %s", (iso, date) => {
    expect(todayKst(fixedClock(iso))).toBe(date);
  });

  it("systemClock 은 날짜 꼴을 준다", () => {
    expect(todayKst(systemClock)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});

describe("kstDateOf", () => {
  it("글자로 된 시각의 한국 날짜. 자정 경계", () => {
    expect(kstDateOf("2026-12-24T14:59:59.999Z")).toBe("2026-12-24");
    expect(kstDateOf("2026-12-24T15:00:00.000Z")).toBe("2026-12-25");
  });
});
