import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  adminChangeRequests,
  adminEvents,
  approvalRoutes,
  routeSteps,
  userRoles,
  roleCapabilities,
  roles,
  users,
} from "../../db/schema";
import { blockedList, submittability } from "../../src/flow/blocked";
import { eligibleStepsOf } from "../../src/flow/resolve";
import { loadActor } from "../../src/flow/access";
import { transition } from "../../src/flow/transition";
import { expectedFor } from "../helpers/flow";
import { expenses, teams } from "../../db/schema";
import { eq } from "drizzle-orm";
import { addDays } from "../../src/time";
import {
  approveStep,
  deactivate,
  dropCapability,
  insertSubmitted,
  setSelfHandling,
  unassign,
} from "../helpers/admin";
import { buildCompany, type Ids } from "../helpers/build-company";
import type { CompanyKey } from "../helpers/companies";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";

const clock = fixedClock("2026-12-24T03:00:00Z");
const at = clock.now();
/** 시험 시각에서 days 일 전. */
const daysAgo = (days: number) => fixedClock(`${addDays("2026-12-24", -days)}T03:00:00Z`).now();

let t: Awaited<ReturnType<typeof openTestDb>>;
let ids: Ids;

beforeAll(async () => {
  t = await openTestDb();
});
afterAll(() => t.sql.end());
beforeEach(() => t.clear());

const build = async (key: CompanyKey) => {
  ids = await buildCompany(t.db, key);
};
const blocked = () => t.db.transaction((tx) => blockedList(tx, clock));
const check = () => t.db.transaction((tx) => submittability(tx));
const eligible = (name: string) =>
  t.db.transaction(async (tx) => [...(await eligibleStepsOf(tx, ids.user(name)))].sort());
const grew = (before: string[], after: string[]) => after.filter((x) => !before.includes(x));

describe("submittability / ⓐ", () => {
  it("c1 E 비활성 → A 가 NO_BACKUP", async () => {
    await build("c1");
    await deactivate(t.db, ids.user("E"));
    expect((await blocked()).a).toEqual([
      { userId: ids.user("A"), routeId: ids.route("기본"), reason: "NO_BACKUP", seq: null },
    ]);
  });

  it("c1 E 비활성 + 스위치 켜짐 → ⓐ 비고 ⓕ 에 A(승인·지급)", async () => {
    await build("c1");
    await deactivate(t.db, ids.user("E"));
    await setSelfHandling(t.db, true);
    const list = await blocked();
    expect(list.a).toEqual([]);
    expect(list.f.selfRoutes).toEqual([
      { userId: ids.user("A"), routeId: ids.route("기본"), approve: true, pay: true },
    ]);
    expect(list.f.switch.enabled).toBe(true);
  });

  it("expense.create 가 없는 사람은 검사하지 않는다", async () => {
    await build("c1");
    await dropCapability(t.db, ids.role("직원"), "expense.create");
    await deactivate(t.db, ids.user("E"));
    await dropCapability(t.db, ids.role("관리자"), "expense.create");
    expect((await check()).blocked).toEqual([]);
  });

  it("팀 조건이 다른 팀인 순서는 그 사람을 검사하지 않는다", async () => {
    await build("c1");
    expect((await check()).blocked).toEqual([]);
  });
});

describe("ⓒ 한 명뿐인 담당", () => {
  it("c2: 대체 승인은 둘이라 없고, pay 는 G·H 둘이라 없다", async () => {
    await build("c2");
    expect((await blocked()).c).toEqual([]);
  });

  it("c2 H 비활성 → pay 유일 보유자 G, 빠지면 G 본인도 막힌다", async () => {
    await build("c2");
    await deactivate(t.db, ids.user("H"));
    const { c } = await blocked();
    expect(c).toHaveLength(1);
    expect(c[0]).toMatchObject({ cap: "pay", onlyHolder: ids.user("G") });
    expect(c[0]!.wouldBlock).toContain(ids.user("G"));
    expect(c[0]!.wouldBlock).toContain(ids.user("개발1팀원"));
    // 가정해 본 것은 남지 않는다.
    expect((await check()).blocked.map((b) => b.userId)).toEqual(
      expect.not.arrayContaining([ids.user("개발1팀원")]),
    );
  });
});

describe("ⓓ 한 번도 안 고르는 순서", () => {
  it("조건이 같은 순서를 뒤에 하나 더 두면 나온다", async () => {
    await build("c2");
    const [again] = await t.db
      .insert(approvalRoutes)
      .values({ documentType: "expense", name: "겹침", priority: 3, minSupplyKrw: 3_000_000 })
      .returning();
    await t.db.insert(routeSteps).values([
      { routeId: again!.id, seq: 1, isPay: false, assigneeKind: "team_lead" },
      {
        routeId: again!.id,
        seq: 2,
        isPay: true,
        assigneeKind: "role",
        roleId: ids.role("재무담당"),
      },
    ]);
    expect((await blocked()).d).toEqual([{ routeId: again!.id }]);
  });
});

describe("ⓑ 자격을 잃은 진행 중 단계", () => {
  const submit = async () => {
    await build("c2");
    return insertSubmitted(t.db, {
      authorId: ids.user("개발1팀원"),
      teamId: ids.team("개발1"),
      at,
      steps: [
        { actorId: ids.user("개발1팀장"), source: "team_lead", teamId: ids.team("개발1") },
        { actorId: ids.user("F"), source: "role", roleId: ids.role("재무검토") },
        { actorId: ids.user("G"), source: "role", roleId: ids.role("재무담당"), isPay: true },
      ],
    });
  };

  it("자격이 있으면 비어 있다", async () => {
    await submit();
    expect((await blocked()).b).toEqual([]);
  });

  it("담당자가 비활성이면 INACTIVE, 자격만 잃으면 NOT_QUALIFIED", async () => {
    const { expenseId } = await submit();
    await deactivate(t.db, ids.user("개발1팀장"));
    await unassign(t.db, ids.user("F"), ids.role("재무검토"));
    expect((await blocked()).b).toEqual([
      { expenseId, seq: 1, actorId: ids.user("개발1팀장"), reason: "INACTIVE", receivers: [ids.user("Q")] },
      { expenseId, seq: 2, actorId: ids.user("F"), reason: "NOT_QUALIFIED", receivers: [ids.user("Q")] },
    ]);
  });

  it("이미 승인한 단계는 빼고 본다", async () => {
    const { stepIds } = await submit();
    await approveStep(t.db, stepIds[0]!, ids.user("개발1팀장"), at);
    await deactivate(t.db, ids.user("개발1팀장"));
    expect((await blocked()).b).toEqual([]);
  });
});

describe("ⓔ·ⓕ", () => {
  it("7일 안의 대기 요청만 ⓔ 에 있고 지난 것은 expired", async () => {
    await build("c2");
    const request = (createdAt: Date) => ({
      requestedBy: ids.user("F"),
      change: {},
      baseVersions: {},
      status: "pending" as const,
      createdAt,
    });
    const [fresh] = await t.db
      .insert(adminChangeRequests)
      .values([request(daysAgo(7)), request(daysAgo(8))])
      .returning();
    expect((await blocked()).e).toEqual([
      {
        requestId: fresh!.id,
        requestedBy: ids.user("F"),
        createdAt: daysAgo(7).toISOString(),
        change: {},
        reason: null,
      },
    ]);
    const statuses = await t.db.select().from(adminChangeRequests).orderBy(adminChangeRequests.id);
    expect(statuses.map((r) => r.status)).toEqual(["pending", "expired"]);
  });

  it("최근 30일 본인 처리와 혼자 바꾼 권한, 스위치를 켠 사람", async () => {
    await build("c4");
    await setSelfHandling(t.db, true);
    const z = ids.user("Z");
    const own = (made: Date) =>
      insertSubmitted(t.db, {
        authorId: z,
        teamId: ids.team("전체"),
        at: made,
        selfHandling: true,
        steps: [
          { actorId: z, source: "self" },
          { actorId: z, source: "self", isPay: true },
        ],
      });
    const recent = await own(daysAgo(30));
    const old = await own(daysAgo(31));
    await approveStep(t.db, recent.stepIds[0]!, z, daysAgo(30));
    await approveStep(t.db, old.stepIds[0]!, z, daysAgo(31));
    const event = (made: Date, alone: boolean, kind: "company" | "grant") => ({
      at: made,
      actorId: z,
      kind,
      target: kind === "company" ? "company:self_handling" : "user:1",
      alone,
    });
    const events = await t.db
      .insert(adminEvents)
      .values([event(daysAgo(31), true, "grant"), event(daysAgo(1), true, "company")])
      .returning();

    const { f } = await blocked();
    expect(f.recentSelf).toEqual([
      { expenseId: recent.expenseId, at: daysAgo(30).toISOString(), docNo: expect.any(String), authorId: z },
    ]);
    expect(f.alone).toEqual([
      { eventId: events[1]!.id, at: daysAgo(1).toISOString(), kind: "company", actorId: z },
    ]);
    expect(f.switch).toEqual({ enabled: true, by: z, at: daysAgo(1).toISOString() });
  });
});

/** 대체 승인만 맡는 사람(지급은 못 해 Z 가 본인 지급을 한다). */
async function backupOnly() {
  const [user] = await t.db
    .insert(users)
    .values({ name: "Y", teamId: ids.team("전체") })
    .returning();
  const [role] = await t.db.insert(roles).values({ name: "대체만" }).returning();
  await t.db
    .insert(roleCapabilities)
    .values({ roleId: role!.id, capability: "expense.backup_approve" });
  await t.db.insert(userRoles).values({ userId: user!.id, roleId: role!.id });
  return user!.id;
}

describe("최근 본인 처리", () => {
  /** Z 가 본인 지급까지 맡는 건. approver 를 주면 승인은 그 사람이 한다. */
  async function own(approver?: () => Promise<number>) {
    await build("c4");
    await setSelfHandling(t.db, true);
    const z = ids.user("Z");
    const y = approver ? await approver() : z;
    const made = await insertSubmitted(t.db, {
      authorId: z,
      teamId: ids.team("전체"),
      at,
      selfHandling: true,
      steps: [
        { actorId: y, source: approver ? "backup" : "self" },
        { actorId: z, source: "self", isPay: true },
      ],
    });
    await approveStep(t.db, made.stepIds[0]!, y, at);
    const actor = await t.db.transaction((tx) => loadActor(tx, z));
    const expected = await expectedFor(t.db, made.expenseId, "2026-12-24");
    // 승인 기록이 version 을 올렸으니 화면처럼 지금 값을 읽는다.
    let [{ version }] = (await t.db
      .select({ version: expenses.version })
      .from(expenses)
      .where(eq(expenses.id, made.expenseId))) as [{ version: number }];
    const run = async (action: "pay" | "cancel_payment" | "cancel_approval") => {
      ({ version } = await t.db.transaction((tx) =>
        transition(tx, made.expenseId, action, actor, clock, {
          version,
          payDate: "2026-12-24",
          expected,
          reason: "정정",
        }),
      ));
    };
    const recent = async () => (await blocked()).f.recentSelf.map((s) => s.expenseId);
    return { ...made, run, recent };
  }

  it("승인했다가 취소한 본인 승인은 안 나온다", async () => {
    const e = await own();
    expect(await e.recent()).toEqual([e.expenseId]);
    await e.run("cancel_approval");
    expect(await e.recent()).toEqual([]);
  });

  it("본인 지급을 취소하면 빠진다", async () => {
    const e = await own(backupOnly);
    expect(await e.recent()).toEqual([]);
    await e.run("pay");
    expect(await e.recent()).toEqual([e.expenseId]);
    await e.run("cancel_payment");
    expect(await e.recent()).toEqual([]);
  });
});

describe("eligibleStepsOf", () => {
  it("A팀장이 B팀장도 되면 원소가 는다", async () => {
    await build("c2");
    const before = await eligible("개발1팀장");
    await t.db
      .update(teams)
      .set({ leadUserId: ids.user("개발1팀장") })
      .where(eq(teams.id, ids.team("개발2")));
    const added = grew(before, await eligible("개발1팀장"));
    expect(added).toContain(`${ids.route("기본")}:1:1:${ids.team("개발2")}`);
    expect(added.every((x) => x.endsWith(`:${ids.team("개발2")}`))).toBe(true);
  });

  it("능력 없는 역할을 받으면 그 역할 단계가 는다", async () => {
    await build("c2");
    await dropCapability(t.db, ids.role("재무검토"), "expense.backup_approve");
    const before = await eligible("개발1팀원");
    await t.db
      .insert(userRoles)
      .values({ userId: ids.user("개발1팀원"), roleId: ids.role("재무검토") });
    expect(grew(before, await eligible("개발1팀원"))).toEqual(
      ["3천만 이상", "3백만 이상", "기본"].map((r) => `${ids.route(r)}:1:2:*`).sort(),
    );
  });

  it("지정한 사람 단계", async () => {
    await build("c2");
    expect(await eligible("Q")).toEqual([`${ids.route("3천만 이상")}:1:3:*`]);
  });

  it("보관한 순서라도 진행 중 건에 박혀 있으면 센다", async () => {
    await build("c3");
    await insertSubmitted(t.db, {
      authorId: ids.user("직원1"),
      teamId: ids.team("전체"),
      at,
      steps: [{ actorId: ids.user("K"), source: "person" }],
    });
    await t.db.update(approvalRoutes).set({ archivedAt: at });
    expect(await eligible("K")).toContain(`${ids.route("기본")}:1:1:*`);
  });

  it("스위치를 켜면 c4 Z 에 self 원소 둘", async () => {
    await build("c4");
    const before = await eligible("Z");
    await setSelfHandling(t.db, true);
    const route = ids.route("기본");
    expect(grew(before, await eligible("Z"))).toEqual([
      `self:${route}:1:approve`,
      `self:${route}:1:pay`,
    ]);
  });

  it("지급이 막혀 있어도 본인 승인 자격은 따로 센다", async () => {
    await build("c4");
    await dropCapability(t.db, ids.role("관리자"), "pay");
    const before = await eligible("Z");
    await setSelfHandling(t.db, true);
    expect(grew(before, await eligible("Z"))).toEqual([`self:${ids.route("기본")}:1:approve`]);
  });

  it("승인이 막혀 있어도 본인 지급 자격은 따로 센다", async () => {
    await build("c4");
    await t.db.update(teams).set({ leadUserId: null });
    const before = await eligible("Z");
    await setSelfHandling(t.db, true);
    expect(grew(before, await eligible("Z"))).toEqual([`self:${ids.route("기본")}:1:pay`]);
  });

  it("진행 중 본인 처리 단계가 되살아나면 원소가 는다", async () => {
    await build("c4");
    await setSelfHandling(t.db, true);
    const z = ids.user("Z");
    const { stepIds } = await insertSubmitted(t.db, {
      authorId: z,
      teamId: ids.team("전체"),
      at,
      selfHandling: true,
      steps: [{ actorId: z, source: "self" }],
    });
    await setSelfHandling(t.db, false);
    const before = await eligible("Z");
    await setSelfHandling(t.db, true);
    expect(grew(before, await eligible("Z"))).toContain(`step:${stepIds[0]}`);
  });
});
