import { describe, expect, it } from "vitest";
import { adminNav } from "../../src/flow/admin-queries";
import type { Capability } from "../../src/flow/capabilities";

const actor = (...caps: Capability[]) => ({ id: 1, caps: new Set(caps) });

describe("설정 메뉴", () => {
  it("능력 없는 직원은 세 메뉴 모두 거짓", () => {
    expect(adminNav(actor("expense.create"))).toEqual({
      people: false,
      teams: false,
      blocked: false,
    });
  });

  it("settings.tax 만 있으면 막힌 곳만", () => {
    expect(adminNav(actor("settings.tax"))).toEqual({ people: false, teams: false, blocked: true });
  });

  it("settings.roles 는 사람과 막힌 곳, settings.people 은 셋 다", () => {
    expect(adminNav(actor("settings.roles"))).toEqual({
      people: true,
      teams: false,
      blocked: true,
    });
    expect(adminNav(actor("settings.people"))).toEqual({
      people: true,
      teams: true,
      blocked: true,
    });
  });
});
