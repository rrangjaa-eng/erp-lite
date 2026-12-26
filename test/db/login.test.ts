/** 실제 로그인: 세션, 잠금, 끊김. */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { expenses, sessions, userRoles, users } from "../../db/schema";
import { adminWrite } from "../../src/flow/admin";
import { loadActor } from "../../src/flow/access";
import { actorFromToken, login, logout } from "../../src/flow/login";
import { hashPassword } from "../../src/flow/password";
import { deactivate } from "../helpers/admin";
import { buildCompany, type Ids } from "../helpers/build-company";
import { fixedClock } from "../helpers/clock";
import { addMs, type Clock } from "../../src/time";
import { DATABASE_URL, openTestDb } from "../helpers/db";
import { sample } from "../helpers/flow";

const jar = new Map<string, string>();
const set = vi.fn<(name: string, value: string, options?: object) => void>((name, value) => {
  jar.set(name, value);
});
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    set,
    delete: (name: string) => jar.delete(name),
  }),
}));

const NOW = "2026-12-24T03:00:00Z";
const after = (minutes: number): Clock => {
  const at = addMs(fixedClock(NOW).now(), minutes * 60_000);
  return { now: () => at };
};
const clock = after(0);
const PASSWORD = "맞는 비밀번호 1";
const DAY = 24 * 60;

let t: Awaited<ReturnType<typeof openTestDb>>;
let ids: Ids;
let hash: string;

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", DATABASE_URL);
  t = await openTestDb();
  hash = await hashPassword(PASSWORD);
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await t.sql.end();
});
beforeEach(async () => {
  await t.clear();
  jar.clear();
  set.mockClear();
  vi.stubEnv("DEV_LOGIN", "0");
  vi.stubEnv("NODE_ENV", "test");
  ids = await buildCompany(t.db, "c3");
  await t.db.update(users).set({ passwordHash: hash });
  await t.db.update(users).set({ loginId: "kim.a" }).where(eq(users.id, ids.user("직원1")));
});

const enter = (password = PASSWORD, at = clock, loginId = "kim.a") =>
  login(t.db, { loginId, password }, at);
const me = async () => {
  const [row] = await t.db.select().from(users).where(eq(users.id, ids.user("직원1")));
  return row!;
};
const failed = { code: "LOGIN_FAILED" };
const unauthenticated = { code: "UNAUTHENTICATED" };
const sha = (token: string) => createHash("sha256").update(token).digest("hex");

describe("로그인", () => {
  it("맞으면 토큰을 주고 DB 에는 SHA-256 만, 14일 뒤 만료", async () => {
    const { token, expiresAt } = await enter();
    expect(token).toMatch(/^[\w-]{43}$/);
    expect(expiresAt).toEqual(after(14 * DAY).now());
    expect(await t.db.select().from(sessions)).toEqual([
      { tokenHash: sha(token), userId: ids.user("직원1"), createdAt: clock.now(), expiresAt },
    ]);
    expect((await actorFromToken(t.db, token, clock)).id).toBe(ids.user("직원1"));
  });

  it("아이디는 대소문자·앞뒤 공백을 가리지 않는다", async () => {
    await expect(enter(PASSWORD, clock, " KIM.A ")).resolves.toHaveProperty("token");
  });

  it.each([
    ["없는 아이디", "nobody", PASSWORD],
    ["빈 아이디", "", PASSWORD],
    ["이상한 아이디", "김 대표' or 1=1", PASSWORD],
    ["아주 긴 아이디", "a".repeat(10_000), PASSWORD],
    ["틀린 비밀번호", "kim.a", "틀린 비밀번호 1"],
    ["공백을 뗀 비밀번호", "kim.a", PASSWORD.replaceAll(" ", "")],
    ["아주 긴 비밀번호", "kim.a", "a".repeat(100_000)],
  ])("%s 는 같은 LOGIN_FAILED", async (_name, loginId, password) => {
    await expect(enter(password, clock, loginId)).rejects.toMatchObject(failed);
    expect(await t.db.select().from(sessions)).toEqual([]);
  });

  it("비활성인 사람과 비밀번호 없는 사람은 못 들어온다", async () => {
    await deactivate(t.db, ids.user("직원1"));
    await expect(enter()).rejects.toMatchObject(failed);
    await t.db.update(users).set({ active: true, passwordHash: null });
    await expect(enter()).rejects.toMatchObject(failed);
  });
});

describe("잠금", () => {
  const wrong = (at = clock) => expect(enter("틀린 비밀번호 1", at)).rejects.toMatchObject(failed);

  it("5번째에 15분 잠기고, 잠긴 동안은 맞아도 거절, 지나면 들어오고 횟수는 0", async () => {
    for (let i = 0; i < 4; i++) await wrong();
    expect(await me()).toMatchObject({ failedLogins: 4, lockedUntil: null });
    await wrong();
    expect(await me()).toMatchObject({ failedLogins: 5, lockedUntil: after(15).now() });

    await expect(enter(PASSWORD, after(14))).rejects.toMatchObject(failed);
    await wrong(after(14));
    // 잠긴 동안의 시도는 잠금을 늘리지 않는다.
    expect(await me()).toMatchObject({ failedLogins: 5, lockedUntil: after(15).now() });

    await expect(enter(PASSWORD, after(15))).resolves.toHaveProperty("token");
    expect(await me()).toMatchObject({ failedLogins: 0, lockedUntil: null });
  });

  it("풀린 뒤 한 번 틀려도 바로 다시 잠기지 않는다", async () => {
    for (let i = 0; i < 5; i++) await wrong();
    await wrong(after(16));
    expect(await me()).toMatchObject({ failedLogins: 1, lockedUntil: null });
  });

  it("동시에 틀려도 빠짐없이 센다", async () => {
    await Promise.all(Array.from({ length: 5 }, () => wrong()));
    expect(await me()).toMatchObject({ failedLogins: 5, lockedUntil: after(15).now() });
  });
});

describe("세션", () => {
  it.each(["", "아무거나", "a".repeat(43), "a".repeat(10_240)])(
    "없는 토큰(%#)은 UNAUTHENTICATED",
    async (token) => {
      await enter();
      await expect(actorFromToken(t.db, token, clock)).rejects.toMatchObject(unauthenticated);
    },
  );

  it("만료 시각부터는 끊긴다", async () => {
    const { token } = await enter();
    await expect(actorFromToken(t.db, token, after(14 * DAY - 1))).resolves.toBeDefined();
    await expect(actorFromToken(t.db, token, after(14 * DAY))).rejects.toMatchObject(
      unauthenticated,
    );
  });

  it("로그아웃하면 그 세션만 지운다", async () => {
    const [a, b] = [await enter(), await enter()];
    await logout(t.db, a.token);
    await expect(actorFromToken(t.db, a.token, clock)).rejects.toMatchObject(unauthenticated);
    await expect(actorFromToken(t.db, b.token, clock)).resolves.toBeDefined();
  });

  it.each([
    ["비활성", { active: false }],
    ["아이디 지움", { loginId: null }],
  ])("관리자가 %s 처리하면 그 사람 세션이 같이 지워진다", async (_name, off) => {
    const { token } = await enter();
    const admin = await loadActor(t.db, ids.user("K"));
    const { version } = await me();
    const change = { kind: "user", op: "update", id: ids.user("직원1"), version, ...off } as const;
    await adminWrite(t.db, admin, change, clock);
    expect(await t.db.select().from(sessions)).toEqual([]);
    await expect(actorFromToken(t.db, token, clock)).rejects.toMatchObject(unauthenticated);
  });

  it("DB 에서 비활성이 된 사람은 세션이 남아 있어도 끊긴다", async () => {
    const { token } = await enter();
    await deactivate(t.db, ids.user("직원1"));
    await expect(actorFromToken(t.db, token, clock)).rejects.toMatchObject(unauthenticated);
  });

  it("마지막으로 로그인할 수 있는 관리자는 자기 아이디를 못 지우고 비활성도 못 한다", async () => {
    // 다른 열쇠 관리자가 있어도 아이디가 없으면 로그인할 수 있는 사람이 아니다.
    const [spare] = await t.db
      .insert(users)
      .values({ name: "예비", teamId: ids.team("전체") })
      .returning();
    const [held] = await t.db
      .select()
      .from(userRoles)
      .where(eq(userRoles.userId, ids.user("K")));
    await t.db.insert(userRoles).values({ userId: spare!.id, roleId: held!.roleId });
    const admin = await loadActor(t.db, ids.user("K"));
    const [row] = await t.db.select().from(users).where(eq(users.id, admin.id));
    const base = { kind: "user", op: "update", id: admin.id, version: row!.version } as const;
    for (const off of [{ loginId: null }, { active: false }]) {
      await expect(adminWrite(t.db, admin, { ...base, ...off }, clock)).rejects.toMatchObject({
        code: "LAST_KEY",
      });
    }
  });
});

describe("화면의 로그인", () => {
  const actions = () => import("../../src/flow/action");

  it("쿠키는 httpOnly·lax, 운영에서만 secure. 로그아웃하면 지운다", async () => {
    const a = await actions();
    vi.stubEnv("NODE_ENV", "production");
    expect(await a.loginAction({ loginId: "kim.a", password: PASSWORD })).toMatchObject({
      ok: true,
    });
    expect(set.mock.calls[0]![2]).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      path: "/",
      secure: true,
    });
    expect(await a.createExpenseAction(sample)).toMatchObject({ ok: true });
    expect(await a.logoutAction()).toMatchObject({ ok: true });
    expect(jar.size).toBe(0);
    expect(await t.db.select().from(sessions)).toEqual([]);
    expect(await a.createExpenseAction(sample)).toMatchObject(unauthenticated);
  });

  it("로그인하지 않으면 지출 행동과 증빙 받기가 모두 UNAUTHENTICATED", async () => {
    const a = await actions();
    jar.set("session", "a".repeat(43));
    const ref = { expenseId: 1, version: 1 };
    for (const done of [
      a.createExpenseAction(sample),
      a.submitAction(ref),
      a.approveAction(ref),
      a.revealAccountAction({ expenseId: 1 }),
      a.downloadEvidenceAction({ id: 1 }),
      a.myExpensesData(),
    ]) {
      expect(await done).toMatchObject(unauthenticated);
    }
  });

  it("세션 쿠키가 있으면 개발 로그인 쿠키보다 먼저다", async () => {
    const a = await actions();
    vi.stubEnv("DEV_LOGIN", "1");
    jar.set("dev_user_id", String(ids.user("K")));
    const { token } = await enter();
    jar.set("session", token);
    expect(await a.createExpenseAction(sample)).toMatchObject({ ok: true });
    const [made] = await t.db.select().from(expenses);
    expect(made!.authorId).toBe(ids.user("직원1"));
    jar.set("session", "a".repeat(43));
    expect(await a.createExpenseAction(sample)).toMatchObject(unauthenticated);
  });
});
