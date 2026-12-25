import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  adminEvents,
  approvalRoutes,
  expenses,
  roles,
  settings,
  taxKinds,
  taxKindVersions,
  teams,
  userRoles,
  users,
} from "../../db/schema";
import { demo, seed } from "../../db/seed";
import { loadActor, loginableKeyHolders } from "../../src/flow/access";
import { install, recover } from "../../src/flow/admin-setup";
import { blockedList, loadRouteRefs, submittability } from "../../src/flow/blocked";
import { myExpenses } from "../../src/flow/expense-screen";
import { systemClock } from "../../src/time";
import { loadRoutes, validateRoutes } from "../../src/flow/routes";
import { deactivate } from "../helpers/admin";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";

const clock = fixedClock("2026-12-24T03:00:00Z");
const env = { INSTALL_SECRET: "시험용-비밀" };
const input = {
  secret: env.INSTALL_SECRET,
  companyName: "예시 회사",
  teamName: "경영",
  adminName: "대표",
};

let t: Awaited<ReturnType<typeof openTestDb>>;

beforeAll(async () => {
  t = await openTestDb();
});
afterAll(() => t.sql.end());
beforeEach(() => t.clear());

const run = (over: Partial<typeof input> = {}, environment: { INSTALL_SECRET?: string } = env) =>
  install(t.db, { ...input, ...over }, environment, clock);
const counts = async () => {
  const size = async (table: Parameters<ReturnType<typeof t.db.select>["from"]>[0]) =>
    (await t.db.select().from(table)).length;
  return {
    teams: await size(teams),
    users: await size(users),
    roles: await size(roles),
    routes: await size(approvalRoutes),
    kinds: await size(taxKinds),
    versions: await size(taxKindVersions),
    settings: await size(settings),
    events: await size(adminEvents),
  };
};
const NOTHING = { teams: 0, users: 0, roles: 0, routes: 0, kinds: 0, versions: 0, settings: 0, events: 0 };
const INSTALLED = { teams: 1, users: 1, roles: 3, routes: 1, kinds: 5, versions: 5, settings: 4, events: 1 };

describe("처음 설치", () => {
  it("처음 틀이 모두 들어가고 기록 setup 한 줄", async () => {
    const { adminId } = await run();
    expect(await counts()).toEqual(INSTALLED);
    const [team] = await t.db.select().from(teams);
    expect(team!.leadUserId).toBe(adminId);
    const [event] = await t.db.select().from(adminEvents);
    expect(event).toMatchObject({ kind: "setup", actorId: null });
    expect((await loadActor(t.db, adminId)).caps.size).toBe(10);
  });

  it("설치 직후 결재 순서에 문제가 없고, 관리자는 대신 승인할 사람이 없다", async () => {
    const { adminId } = await run();
    await t.db.transaction(async (tx) => {
      const issues = validateRoutes(await loadRoutes(tx, "expense"), await loadRouteRefs(tx));
      expect(issues).toEqual([]);
      expect((await submittability(tx)).blocked).toMatchObject([
        { userId: adminId, reason: "NO_BACKUP" },
      ]);
    });
  });

  it("두 번째는 ALREADY_INSTALLED, 아무것도 안 씀", async () => {
    await run();
    await expect(run({ teamName: "다른" })).rejects.toMatchObject({ code: "ALREADY_INSTALLED" });
    expect(await counts()).toEqual(INSTALLED);
  });

  it("동시에 두 번 → 하나만 성공", async () => {
    const done = await Promise.allSettled([run(), run({ teamName: "다른" })]);
    expect(done.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(done.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "ALREADY_INSTALLED" },
    });
    expect(await counts()).toEqual(INSTALLED);
  });

  it("중간에 오류가 나면 전부 되돌리고, 같은 입력으로 다시 된다", async () => {
    await t.db.insert(roles).values({ name: "직원" });
    await expect(run()).rejects.toThrow();
    expect(await counts()).toEqual({ ...NOTHING, roles: 1 });
    await t.db.delete(roles);
    await run();
  });

  it("비밀값이 없으면 NOT_FOUND, 틀리면 UNAUTHENTICATED", async () => {
    await expect(run({}, {})).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(run({ secret: "" }, { INSTALL_SECRET: "" })).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    for (const secret of ["", "틀림", `${env.INSTALL_SECRET}x`]) {
      await expect(run({ secret })).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    }
    expect(await counts()).toEqual(NOTHING);
  });

  it("빈 이름은 거부", async () => {
    await expect(run({ adminName: " " })).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(await counts()).toEqual(NOTHING);
  });
});

describe("복구", () => {
  it("비활성 사람을 열쇠 보유자로 되살리고 기록 recover", async () => {
    const { adminId } = await run();
    await deactivate(t.db, adminId);
    await t.db.delete(userRoles).where(eq(userRoles.userId, adminId));
    await recover(t.db, { secret: env.INSTALL_SECRET, userId: adminId }, env, clock);
    expect(await t.db.transaction(loginableKeyHolders)).toEqual([adminId]);
    const events = await t.db.select().from(adminEvents).orderBy(adminEvents.id);
    expect(events.at(-1)).toMatchObject({ kind: "recover", actorId: null });
  });

  it("열쇠 역할이 없으면 「복구 관리자」를 만든다", async () => {
    const { adminId } = await run();
    await t.db.update(roles).set({ archivedAt: clock.now() });
    await recover(t.db, { secret: env.INSTALL_SECRET, userId: adminId }, env, clock);
    expect((await t.db.select().from(roles)).map((r) => r.name)).toContain("복구 관리자");
  });

  it("비밀값이 틀리거나 없는 사람이면 거부", async () => {
    await run();
    await expect(
      recover(t.db, { secret: "틀림", userId: 1 }, env, clock),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    await expect(
      recover(t.db, { secret: env.INSTALL_SECRET, userId: 999 }, env, clock),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("개발용 시드", () => {
  it("빈 DB 에 데모 회사 7명과 지출 몇 건, 두 번째는 거부", async () => {
    await seed(t.db);
    expect(await t.db.select().from(users)).toHaveLength(7);
    const rows = await t.db.select().from(expenses).orderBy(expenses.id);
    expect(rows.map((e) => e.status)).toEqual(["draft", "submitted", "paid"]);
    await expect(seed(t.db)).rejects.toMatchObject({ code: "ALREADY_INSTALLED" });
  });

  it("데모 직원의 「내 지출결의」가 갈래마다 있고 세 단계로 결재된다", async () => {
    await seed(t.db);
    await demo(t.db);
    const [author] = await t.db.select().from(users).where(eq(users.name, "서민재"));
    const actor = await loadActor(t.db, author!.id);
    const { items, paid } = await t.db.transaction((tx) => myExpenses(tx, actor, systemClock));
    expect(items.map((i) => i.stage).filter((s) => s === "going")).toHaveLength(6);
    expect(items.filter((i) => i.stage === "returned").map((i) => i.payable)).toEqual([102_850]);
    expect(paid).toMatchObject({ count: 2, total: 2_991_500 });
    expect(items.filter((i) => i.stage === "going").map((i) => i.payable)).toEqual([
      2_127_400, 1_600_000, 1_100_000, 295_240, 203_500, 45_980,
    ]);
    expect(items[0]!.steps.map((s) => s.label)).toEqual(["팀장", "경영관리", "지급"]);
  });

  it("「결재가 막힌 곳」에 보여 줄 줄과 스위치 기록이 있다", async () => {
    await seed(t.db);
    const list = await t.db.transaction((tx) => blockedList(tx, systemClock));
    expect(list.a.map((b) => b.reason)).toEqual(["TEAM_LEAD_MISSING"]);
    expect(list.b).toHaveLength(1);
    expect(list.b[0]!.receivers.length).toBeGreaterThan(0);
    expect(list.e).toHaveLength(1);
    expect(list.e[0]!.requestedBy).not.toBe(1);
    expect(list.f.switch).toMatchObject({ enabled: true, by: 1 });
  });
});
