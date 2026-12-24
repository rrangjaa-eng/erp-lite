import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { openTestDb, DATABASE_URL } from "../helpers/db";
import { sample } from "../helpers/flow";

const jar = new Map<string, string>();
const setOptions: unknown[] = [];
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    set: (name: string, value: string, options: unknown) => {
      jar.set(name, value);
      setOptions.push(options);
    },
  }),
}));

let t: Awaited<ReturnType<typeof openTestDb>>;
let u: Awaited<ReturnType<typeof t.reset>>;

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", DATABASE_URL);
  t = await openTestDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await t.sql.end();
});
beforeEach(async () => {
  u = await t.reset();
  jar.clear();
  vi.stubEnv("DEV_LOGIN", "1");
});

const load = () => import("../../src/flow/action");

describe("서버 행동", () => {
  it("로그인하지 않으면 UNAUTHENTICATED", async () => {
    const a = await load();
    expect(await a.createExpenseAction(sample)).toEqual({ ok: false, code: "UNAUTHENTICATED" });
  });

  it("DEV_LOGIN=1 이 아니면 개발용 로그인과 쿠키가 모두 안 통한다", async () => {
    const a = await load();
    jar.set("dev_user_id", String(u.member.id));
    vi.stubEnv("DEV_LOGIN", "");
    expect(await a.devLoginAction({ userId: u.member.id })).toMatchObject({
      code: "UNAUTHENTICATED",
    });
    expect(await a.createExpenseAction(sample)).toMatchObject({ code: "UNAUTHENTICATED" });
  });

  it("로그인 → 작성 → 제출, 잘못된 입력은 칸 이름과 함께", async () => {
    const a = await load();
    expect(await a.devLoginAction({ userId: u.member.id })).toEqual({ ok: true, data: null });
    expect(setOptions.at(-1)).toEqual({ httpOnly: true, sameSite: "lax", path: "/" });
    expect(await a.createExpenseAction({ ...sample, supplyKrw: "" })).toEqual({
      ok: false,
      code: "INVALID_INPUT",
      field: "supplyKrw",
    });
    const made = await a.createExpenseAction(sample);
    if (!made.ok) throw new Error(made.code);
    const ref = { expenseId: made.data.id, version: made.data.version };
    expect(await a.submitAction(ref)).toMatchObject({ ok: true });
    expect(await a.submitAction(ref)).toEqual({ ok: false, code: "CONFLICT" });
  });

  it("없는 사용자로는 로그인할 수 없다", async () => {
    const a = await load();
    expect(await a.devLoginAction({ userId: 9999 })).toMatchObject({ code: "UNAUTHENTICATED" });
  });
});
