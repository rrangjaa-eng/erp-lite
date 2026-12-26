import { describe, expect, it } from "vitest";
import {
  canSetPasswordOf,
  canViewAdmin,
  CAPABILITY_KEYS,
  SENSITIVE,
  type Capability,
} from "../../../src/flow/capabilities";

describe("능력 목록", () => {
  it("능력은 10개이고 민감은 expense.create 빼고 9개", () => {
    expect(CAPABILITY_KEYS).toHaveLength(10);
    expect([...SENSITIVE].sort()).toEqual(
      CAPABILITY_KEYS.filter((k) => k !== "expense.create").sort(),
    );
  });

  it("막힌 곳·기록 보기는 settings.* 하나면 된다", () => {
    expect(canViewAdmin(new Set(["settings.tax"]))).toBe(true);
    expect(canViewAdmin(new Set(["expense.manage", "pay"]))).toBe(false);
    expect(canViewAdmin(new Set())).toBe(false);
  });
});

describe("canSetPasswordOf", () => {
  const caps = (...list: Capability[]) => new Set(list);
  const all = new Set(CAPABILITY_KEYS);
  const hr = caps("settings.people", "expense.create");

  it.each([
    ["내 것", hr, hr, true, true],
    ["사람 관리 권한이 없으면 내 것도", caps("expense.create"), caps(), true, false],
    ["능력이 내 안에 있는 사람", hr, caps("expense.create"), false, true],
    ["나에게 없는 능력이 있는 사람", hr, caps("expense.create", "pay"), false, false],
    ["열쇠를 가진 사람(나도 전부 가져도)", all, caps("settings.people", "settings.roles"), false, false],
    ["열쇠 반쪽만 가진 사람", all, caps("settings.roles"), false, true],
  ])("%s", (_name, actor, target, isSelf, expected) => {
    expect(canSetPasswordOf(actor, target, isSelf)).toBe(expected);
  });
});
