/** 화면이 부르는 관리자 서버 행동: 쿠키 로그인부터 DB 까지. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { adminEvents, roles, settings, userRoles, users } from "../../db/schema";
import { buildCompany, type Ids } from "../helpers/build-company";
import { fixedClock } from "../helpers/clock";
import { DATABASE_URL, openTestDb } from "../helpers/db";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
  }),
}));

let t: Awaited<ReturnType<typeof openTestDb>>;
let ids: Ids;

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", DATABASE_URL);
  t = await openTestDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await t.sql.end();
});
beforeEach(async () => {
  await t.clear();
  ids = await buildCompany(t.db, "c1");
  await t.db.insert(settings).values({ key: "default_role_id", value: ids.role("직원") });
  jar.clear();
  vi.stubEnv("DEV_LOGIN", "1");
});

const load = () => import("../../src/flow/admin-action");
const login = (name: string) => jar.set("dev_user_id", String(ids.user(name)));
const events = () => t.db.select().from(adminEvents).orderBy(adminEvents.id);
const row = async (name: string) =>
  (await t.db.select().from(users).where(eq(users.id, ids.user(name))))[0]!;
const rolesOf = async (userId: number) =>
  (await t.db.select().from(userRoles).where(eq(userRoles.userId, userId)))
    .map((r) => r.roleId)
    .sort((a, b) => a - b);

/** 지금 그대로의 입력. 바꿀 칸만 덮어쓴다. */
const form = async (name: string, over: object = {}) => {
  const { id, name: current, teamId, active, version } = await row(name);
  const roleIds = await rolesOf(id);
  return { userId: id, version, name: current, teamId, active, roleIds, ...over };
};

describe("사람 저장", () => {
  it("직원은 savePerson 과 사람 목록이 FORBIDDEN", async () => {
    const a = await load();
    login("B");
    expect(await a.savePersonAction(await form("C", { name: "씨" }))).toEqual({
      ok: false,
      code: "FORBIDDEN",
    });
    expect(await a.peoplePageData()).toEqual({ ok: false, code: "FORBIDDEN" });
  });

  it("settings.people 만 있으면 기본 역할일 때만 사람을 더한다", async () => {
    const [hr] = await t.db.insert(roles).values({ name: "인사" }).returning();
    await t.sql`insert into role_capabilities values (${hr!.id}, 'settings.people')`;
    await t.db.insert(userRoles).values({ userId: ids.user("B"), roleId: hr!.id });
    const a = await load();
    login("B");
    const add = (role: string) => ({
      name: "새사람",
      teamId: ids.team("디자인"),
      active: true,
      roleIds: [ids.role(role)],
    });
    expect(await a.savePersonAction(add("관리자"))).toMatchObject({ code: "FORBIDDEN" });
    expect(await a.savePersonAction(add("직원"))).toMatchObject({
      ok: true,
      data: { status: "saved" },
    });
    // 남의 역할은 못 바꾼다.
    expect(
      await a.savePersonAction(await form("C", { roleIds: [ids.role("관리자")] })),
    ).toMatchObject({ code: "FORBIDDEN" });
  });

  it("미리보기는 누가 무엇을 얻는지 알려 주고 아무것도 안 바꾼다", async () => {
    const a = await load();
    login("A");
    const done = await a.previewPersonAction(
      await form("B", { roleIds: [ids.role("직원"), ids.role("경영지원")] }),
    );
    expect(done).toMatchObject({
      ok: true,
      data: { gains: [{ userId: ids.user("B") }] },
    });
    expect(done.ok && done.data?.gains[0]?.caps).toContain("pay");
    expect(await events()).toEqual([]);
    expect(await a.previewPersonAction(await form("B"))).toEqual({ ok: true, data: null });
  });

  it("이름과 역할을 함께 바꾸면 기록 한 줄, 되돌리면 두 줄이고 둘 다 돌아온다", async () => {
    const a = await load();
    login("A");
    const before = await rolesOf(ids.user("B"));
    const saved = await a.savePersonAction(
      await form("B", { name: "비", roleIds: [ids.role("직원"), ids.role("경영지원")] }),
    );
    if (!saved.ok || saved.data.status !== "saved") throw new Error("저장돼야 해요");
    expect(await events()).toHaveLength(1);

    expect(await a.undoAdminAction({ eventId: saved.data.eventId })).toMatchObject({
      ok: true,
      data: { status: "saved" },
    });
    expect(await events()).toHaveLength(2);
    expect((await row("B")).name).toBe("B");
    expect(await rolesOf(ids.user("B"))).toEqual(before);
  });

  it("바뀐 것이 없으면 아무것도 안 남긴다", async () => {
    const a = await load();
    login("A");
    expect(await a.savePersonAction(await form("B"))).toEqual({
      ok: true,
      data: { status: "unchanged" },
    });
    expect(await events()).toEqual([]);
  });

  it("그 사이 바뀌었으면 CONFLICT", async () => {
    const a = await load();
    login("A");
    const old = await form("B", { name: "비" });
    expect(await a.savePersonAction({ ...old, name: "먼저" })).toMatchObject({ ok: true });
    expect(await a.savePersonAction(old)).toMatchObject({ code: "CONFLICT" });
  });

  it("빈 이름은 고치는 방법을 알려 준다", async () => {
    const a = await load();
    login("A");
    expect(await a.savePersonAction(await form("B", { name: "  " }))).toEqual({
      ok: false,
      code: "INVALID_INPUT",
      field: "이름을 적어 주세요.",
    });
  });

  it.each([0, -1, 1.5, "1", 999_999_999])("userId %j 는 INVALID_INPUT", async (userId) => {
    const a = await load();
    login("A");
    expect(await a.savePersonAction(await form("B", { userId }))).toMatchObject({
      code: "INVALID_INPUT",
    });
  });
});

describe("새 사람", () => {
  it("만든 사람의 id 를 돌려줘 화면이 바로 고를 수 있다", async () => {
    const a = await load();
    login("A");
    const done = await a.savePersonAction({
      name: "새사람",
      teamId: ids.team("디자인"),
      active: true,
      roleIds: [ids.role("직원")],
    });
    const [made] = await t.db.select().from(users).where(eq(users.name, "새사람"));
    expect(done).toMatchObject({ ok: true, data: { status: "saved", target: `user:${made!.id}` } });
  });
});

describe("권한 없는 사람에게는 대상에 따라 다른 답을 주지 않는다", () => {
  const forbidden = { ok: false, code: "FORBIDDEN" };

  it.each(["savePersonAction", "previewPersonAction"] as const)(
    "%s: 없는 사람·틀린 version·틀린 값·같은 값 모두 FORBIDDEN",
    async (action) => {
      const a = await load();
      login("B");
      const same = await form("C");
      for (const probe of [
        { ...same, userId: 999_999_999 },
        { ...same, version: same.version + 1 },
        { ...same, version: undefined },
        { ...same, name: "추측" },
        same,
      ]) {
        expect(await a[action](probe)).toEqual(forbidden);
      }
    },
  );

  it("되돌리기: 없는 기록·설치 기록·사람 기록 모두 FORBIDDEN", async () => {
    const a = await load();
    login("A");
    const saved = await a.savePersonAction(await form("C", { name: "씨" }));
    if (!saved.ok || saved.data.status !== "saved") throw new Error("저장돼야 해요");
    const [setup] = await t.db
      .insert(adminEvents)
      .values({ at: fixedClock("2026-12-24T03:00:00Z").now(), kind: "setup", target: "company" })
      .returning();
    login("B");
    for (const eventId of [999_999_999, setup!.id, saved.data.eventId]) {
      expect(await a.undoAdminAction({ eventId })).toEqual(forbidden);
    }
  });
});
