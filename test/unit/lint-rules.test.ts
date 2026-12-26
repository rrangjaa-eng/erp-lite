import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const eslint = new ESLint();

async function errors(code: string, filePath: string): Promise<string[]> {
  const [result] = await eslint.lintText(code, { filePath });
  return (result?.messages ?? []).map((m) => m.ruleId ?? m.message);
}

const syntax = "no-restricted-syntax";
const imports = "no-restricted-imports";

describe("lint 규칙이 실제로 걸린다", () => {
  it.each([
    ["export const a = (x?: number) => x ?? 0;", "src/flow/x.ts", syntax],
    ["export const a = (x?: number) => x ?? 1;", "app/x.ts", syntax],
    ["export const a = (x: number) => x || 0;", "src/money/x.ts", syntax],
    ["export const a = Math.floor(1.5);", "src/flow/x.ts", syntax],
    ["export const a = new Date();", "src/flow/x.ts", syntax],
    ["export const a = Date.now();", "src/money/x.ts", syntax],
    ["export const a = new Date();", "test/unit/x.test.ts", syntax],
    ["export const a = 1 as unknown as string;", "src/flow/x.ts", syntax],
    ["export const a: any = 1;", "src/flow/x.ts", "@typescript-eslint/no-explicit-any"],
    ["// @ts-ignore\nexport const a = 1;", "src/flow/x.ts", "@typescript-eslint/ban-ts-comment"],
    ["try { f(); } catch {}", "src/flow/x.ts", "no-empty"],
    ["export const a = (p: P) => p.waitForTimeout(1);", "test/unit/x.test.ts", "no-restricted-properties"],
    ['import "drizzle-orm";', "app/x.ts", imports],
    ['import "../db/schema";', "app/x.ts", imports],
    ['import "postgres";', "src/money/x.ts", imports],
    ['import "../flow/machine";', "src/money/x.ts", imports],
    ['import "../time";', "src/money/x.ts", imports],
    ['import "./other.test";', "test/unit/x.test.ts", imports],
    ['import "drizzle-orm";', "src/x.ts", imports],
    ['import "../db/client";', "src/time.ts", imports],
    ['export const a = (s: string) => s === "paid";', "src/flow/transition.ts", syntax],
    ['export const a = (s: string) => s !== "draft";', "app/x.ts", syntax],
    ['export const a = (s: string) => { switch (s) { case "approved": return 1; } };', "src/flow/permissions.ts", syntax],
    ["export const a = (u: U) => u.role === 'admin';", "src/flow/transition.ts", syntax],
    ["export const a = (u: U) => u.role !== 'admin';", "src/flow/machine.ts", syntax],
    ["export const a = (role: R) => role.name === '관리자';", "src/flow/x.ts", syntax],
    ["export const a = eq(roles.name, '관리자');", "src/flow/x.ts", syntax],
    ["export const a = (r: R) => r.roleId === 3;", "src/flow/x.ts", syntax],
    ["export const a = eq(userRoles.roleId, 3);", "src/flow/x.ts", syntax],
    ["export const a = (u: U) => u.role === 'admin';", "src/flow/permissions.ts", syntax],
  ])("막는다: %s (%s)", async (code, filePath, rule) => {
    expect(await errors(code, filePath)).toContain(rule);
  });

  it.each([
    ["export const a = Math.floor(1.5);", "src/money/x.ts"],
    ["export const a = new Date();", "src/time.ts"],
    ["export const a = new Date(0);", "test/helpers/clock.ts"],
    ["export const a = (x?: number) => x ?? 0;", "test/unit/x.test.ts"],
    ['import "../helpers/clock";', "test/unit/x.test.ts"],
    ['export const a = (s: string) => s === "paid";', "src/flow/machine.ts"],
    ["export const a = (t: T, n: string) => t.name === n;", "src/flow/x.ts"],
    ["export const a = (r: R, id: number) => r.roleId === id;", "src/flow/x.ts"],
    ['import "drizzle-orm";', "src/flow/x.ts"],
    ['import "postgres";', "db/client.ts"],
  ])("통과: %s (%s)", async (code, filePath) => {
    expect(await errors(code, filePath)).toEqual([]);
  });
});
