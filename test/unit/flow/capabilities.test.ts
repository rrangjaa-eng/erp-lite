import { describe, expect, it } from "vitest";
import { canViewAdmin, CAPABILITY_KEYS, SENSITIVE } from "../../../src/flow/capabilities";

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
