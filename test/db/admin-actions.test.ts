/** 화면이 부르는 관리자 서버 행동: 쿠키 로그인부터 DB 까지. */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  adminChangeRequests,
  adminEvents,
  expenses,
  roles,
  settings,
  teams,
  userRoles,
  users,
} from "../../db/schema";
import { deactivate, insertSubmitted } from "../helpers/admin";
import { buildCompany, type Ids } from "../helpers/build-company";
import type { CompanyKey } from "../helpers/companies";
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

/** 기본(c1) 말고 다른 증명표 회사로 다시 만든다. */
const company = async (key: CompanyKey) => {
  await t.clear();
  ids = await buildCompany(t.db, key);
  await t.db.insert(settings).values({ key: "default_role_id", value: ids.role("직원") });
};
const teamRow = async (name: string) =>
  (await t.db.select().from(teams).where(eq(teams.id, ids.team(name))))[0]!;
/** 「팀」 칸 전체. 바꿀 칸만 덮어쓴다. */
const teamForm = async (name: string, over: object = {}) => {
  const { id, name: current, leadUserId, version } = await teamRow(name);
  return { teamId: id, version, name: current, leadUserId, ...over };
};
/** 제출돼 팀장 차례인 건. */
const submittedBy = (author: string, team: string, lead: string, payer: string) =>
  insertSubmitted(t.db, {
    authorId: ids.user(author),
    teamId: ids.team(team),
    at: fixedClock("2026-12-24T03:00:00Z").now(),
    steps: [
      { actorId: ids.user(lead), source: "team_lead", teamId: ids.team(team) },
      { actorId: ids.user(payer), source: "role", isPay: true, roleId: ids.role("관리자") },
    ],
  });
const value = <T>(done: { ok: true; data: T } | { ok: false; code: string }): T => {
  if (!done.ok) throw new Error(done.code);
  return done.data;
};

describe("팀·팀장", () => {
  it("화면은 팀마다 팀장과 인원, 그리고 고를 사람을 준다", async () => {
    const a = await load();
    login("A");
    const screen = value(await a.teamsPageData());
    expect(screen.teams.find((x) => x.id === ids.team("디자인"))).toEqual({
      id: ids.team("디자인"),
      name: "디자인",
      leadUserId: ids.user("A"),
      leadName: "A",
      members: 3,
      version: 1,
    });
    expect(screen.people).toContainEqual({ id: ids.user("B"), name: "B", active: true });
  });

  it("c2 F 가 자기를 영업1 팀장으로 → requested", async () => {
    await company("c2");
    const a = await load();
    login("F");
    const form = await teamForm("영업1", { leadUserId: ids.user("F") });
    expect(value(await a.previewTeamAction(form))).toMatchObject({ needsApproval: true });
    expect(value(await a.saveTeamAction(form))).toMatchObject({ status: "requested" });
    expect((await teamRow("영업1")).leadUserId).toBe(ids.user("영업1팀장"));
  });

  it("c3 팀장 비우기 → 저장, 낼 수 없는 사람 없음", async () => {
    await company("c3");
    await t.db
      .update(teams)
      .set({ leadUserId: ids.user("K") })
      .where(eq(teams.id, ids.team("전체")));
    const a = await load();
    login("K");
    const form = await teamForm("전체", { leadUserId: null });
    expect(value(await a.previewTeamAction(form))).toMatchObject({ cannotSubmit: [] });
    expect(value(await a.saveTeamAction(form))).toMatchObject({ status: "saved" });
  });

  it("c1 디자인 팀장을 비우면 미리보기에 B·C·D 낼 수 없음", async () => {
    const a = await load();
    login("A");
    const preview = value(await a.previewTeamAction(await teamForm("디자인", { leadUserId: null })));
    expect(new Set(preview!.cannotSubmit.map((b) => b.userId))).toEqual(
      new Set(["B", "C", "D"].map(ids.user)),
    );
    expect((await teamRow("디자인")).leadUserId).toBe(ids.user("A"));
  });

  it("진행 중 건이 있으면 넘겨야 할 단계를 알려 준다", async () => {
    await submittedBy("B", "디자인", "A", "A");
    const a = await load();
    login("A");
    const preview = value(
      await a.previewTeamAction(await teamForm("디자인", { leadUserId: ids.user("E") })),
    );
    expect(preview!.stepsToReassign).toHaveLength(1);
  });

  it("비활성인 사람을 팀장으로 → INVALID_INPUT", async () => {
    await deactivate(t.db, ids.user("B"));
    const a = await load();
    login("A");
    const form = await teamForm("디자인", { leadUserId: ids.user("B") });
    expect(await a.saveTeamAction(form)).toMatchObject({ code: "INVALID_INPUT" });
  });

  it("같은 이름의 팀은 만들 수 없다", async () => {
    const a = await load();
    login("A");
    expect(await a.saveTeamAction({ name: " 디자인 ", leadUserId: null })).toEqual({
      ok: false,
      code: "INVALID_INPUT",
      field: "같은 이름의 팀이 있어요.",
    });
  });

  it("지우기는 소속 0명만, 되돌리면 다시 생긴다", async () => {
    const a = await load();
    login("A");
    const full = await teamRow("디자인");
    expect(await a.deleteTeamAction({ teamId: full.id, version: full.version })).toEqual({
      ok: false,
      code: "INVALID_INPUT",
      field: "사람이 있는 팀은 지울 수 없어요.",
    });
    const made = value(await a.saveTeamAction({ name: "빈팀", leadUserId: null }));
    if (made.status !== "saved") throw new Error("저장돼야 해요");
    const teamId = Number(made.target.split(":")[1]);
    const gone = value(await a.deleteTeamAction({ teamId, version: 1 }));
    if (gone.status !== "saved") throw new Error("저장돼야 해요");
    value(await a.undoAdminAction({ eventId: gone.eventId }));
    expect(await t.db.select().from(teams).where(eq(teams.name, "빈팀"))).toHaveLength(1);
  });

  it("바뀐 것이 없으면 안 남기고, 낡은 version 은 CONFLICT", async () => {
    const a = await load();
    login("A");
    expect(value(await a.saveTeamAction(await teamForm("디자인")))).toEqual({
      status: "unchanged",
    });
    expect(await a.saveTeamAction(await teamForm("디자인", { version: 9 }))).toMatchObject({
      code: "CONFLICT",
    });
    expect(await events()).toEqual([]);
  });

  it("settings.people 이 없으면 대상이 무엇이든 FORBIDDEN", async () => {
    const a = await load();
    login("B");
    const forbidden = { ok: false, code: "FORBIDDEN" };
    expect(await a.teamsPageData()).toEqual(forbidden);
    for (const teamId of [ids.team("디자인"), 999_999_999]) {
      const form = { teamId, version: 1, name: "추측", leadUserId: null };
      expect(await a.saveTeamAction(form)).toEqual(forbidden);
      expect(await a.previewTeamAction(form)).toEqual(forbidden);
      expect(await a.deleteTeamAction({ teamId, version: 1 })).toEqual(forbidden);
    }
  });
});

/** 「재무」처럼 설정 능력 하나만 가진 사람을 만든다. */
const giveOnly = async (name: string, capability: string) => {
  const [role] = await t.db.insert(roles).values({ name: capability }).returning();
  await t.sql`insert into role_capabilities values (${role!.id}, ${capability})`;
  await t.db.insert(userRoles).values({ userId: ids.user(name), roleId: role!.id });
};

describe("결재가 막힌 곳", () => {
  const forbidden = { ok: false, code: "FORBIDDEN" };

  it("설정 능력이 없으면 FORBIDDEN", async () => {
    const a = await load();
    login("B");
    expect(await a.blockedPageData()).toEqual(forbidden);
  });

  it("설정 능력이 없으면 기한 지난 요청도 건드리지 않는다", async () => {
    await t.db.insert(adminChangeRequests).values({
      requestedBy: ids.user("A"),
      change: {},
      baseVersions: {},
      status: "pending",
      createdAt: fixedClock("2000-01-01T00:00:00Z").now(),
    });
    const a = await load();
    login("B");
    expect(await a.blockedPageData()).toEqual(forbidden);
    const [request] = await t.db.select().from(adminChangeRequests);
    expect(request).toMatchObject({ status: "pending", decidedAt: null });
  });

  it("settings.tax 만 있으면 목록은 보이고 스위치·승인은 FORBIDDEN", async () => {
    await giveOnly("B", "settings.tax");
    const a = await load();
    login("B");
    const screen = value(await a.blockedPageData());
    expect(screen.can).toEqual({ rules: false });
    // 고칠 화면 링크는 열 수 있는 것만 낸다.
    expect(screen.open).toEqual({ people: false, teams: false, blocked: true });
    const form = { enabled: true, version: 0 };
    expect(await a.setSelfHandlingAction(form)).toEqual(forbidden);
    expect(await a.previewSelfHandlingAction(form)).toEqual(forbidden);
    expect(await a.decideRequestAction({ requestId: 999, decision: "approve" })).toEqual(forbidden);
  });

  it("c4 Z 가 켜면 누가 언제 켰는지와 혼자 바꾼 기록이 보인다", async () => {
    await company("c4");
    const a = await load();
    login("Z");
    expect(value(await a.setSelfHandlingAction({ enabled: true, version: 0 }))).toMatchObject({
      status: "saved",
      alone: true,
    });
    const screen = value(await a.blockedPageData());
    expect(screen.f.switch).toMatchObject({ enabled: true, by: ids.user("Z"), version: 1 });
    expect(screen.f.alone).toMatchObject([{ kind: "company", actorId: ids.user("Z") }]);
  });

  it("켜기 미리보기에 c1(E 비활성) A 승인·지급", async () => {
    await deactivate(t.db, ids.user("E"));
    const a = await load();
    login("A");
    const preview = value(await a.previewSelfHandlingAction({ enabled: true, version: 0 }));
    expect(preview!.selfHandled).toEqual([{ userId: ids.user("A"), approve: true, pay: true }]);
    expect(await events()).toEqual([]);
  });

  it("c2 대기 요청이 보이고, 다른 관리자가 승인하면 사라진다", async () => {
    await company("c2");
    const a = await load();
    login("F");
    value(await a.saveTeamAction(await teamForm("영업1", { leadUserId: ids.user("F") })));
    const mine = value(await a.blockedPageData());
    expect(mine.e).toMatchObject([
      {
        requestedBy: ids.user("F"),
        change: { kind: "team", id: ids.team("영업1"), leadUserId: ids.user("F") },
      },
    ]);
    const [request] = await t.db.select().from(adminChangeRequests);
    const decide = { requestId: request!.id, decision: "approve" };
    expect(await a.decideRequestAction(decide)).toEqual(forbidden);

    login("인사팀장");
    expect(value(await a.decideRequestAction(decide))).toEqual({ status: "approved" });
    expect(value(await a.blockedPageData()).e).toEqual([]);
    expect((await teamRow("영업1")).leadUserId).toBe(ids.user("F"));
  });

  it("막힌 단계에는 문서 번호·넘길 사람이 있고, 그 값으로 담당을 바꾼다", async () => {
    const { expenseId } = await submittedBy("B", "디자인", "A", "A");
    await t.db
      .update(teams)
      .set({ leadUserId: ids.user("E") })
      .where(eq(teams.id, ids.team("디자인")));
    const a = await load();
    login("A");
    const [step] = value(await a.blockedPageData()).b;
    expect(step).toMatchObject({
      expenseId,
      title: "강의료",
      authorId: ids.user("B"),
      actorId: ids.user("A"),
      current: true,
      canReassign: true,
    });
    expect(step!.docNo).toMatch(/^EX-/);
    expect(step!.receivers).toContain(ids.user("E"));

    const { reassignAction } = await import("../../src/flow/action");
    value(
      await reassignAction({ expenseId, version: step!.version, toUserId: ids.user("E") }),
    );
    expect(value(await a.blockedPageData()).b).toEqual([]);
  });

  it("지출을 볼 수 없는 설정 담당자에게는 제목을 주지 않고 담당 바꾸기도 막는다", async () => {
    await submittedBy("B", "디자인", "A", "A");
    await t.db.update(teams).set({ leadUserId: null }).where(eq(teams.id, ids.team("디자인")));
    await giveOnly("C", "settings.tax");
    const a = await load();
    login("C");
    const [step] = value(await a.blockedPageData()).b;
    expect(step).toMatchObject({ title: null, canReassign: false });
    expect(await t.db.select().from(expenses)).toHaveLength(1);
  });
});

/**
 * 화면이 table 을 읽으려는 순간에 다른 접속의 쓰기가 확정되게 한다.
 * table 을 잠가 화면을 세운 뒤, 같은 트랜잭션에서 고치고 커밋한다.
 */
async function writtenMidRead<T>(table: string, write: string, read: () => Promise<T>) {
  const writer = await t.sql.reserve();
  try {
    await writer`begin`;
    await writer.unsafe(`lock table ${table} in access exclusive mode`);
    const reading = read();
    for (let i = 0; ; i++) {
      const [row] = await t.sql`select count(*)::int as n from pg_locks
        where locktype = 'relation' and not granted`;
      if (row!.n > 0) break;
      if (i > 500) throw new Error("화면이 잠금에 닿지 않았다");
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await writer.unsafe(write);
    await writer`commit`;
    return await reading;
  } finally {
    writer.release();
  }
}

describe("화면은 한 시점을 읽는다", () => {
  it("읽는 사이에 대기 요청이 결정돼도 「결재가 막힌 곳」은 뜬다", async () => {
    await company("c2");
    const a = await load();
    login("F");
    value(await a.saveTeamAction(await teamForm("영업1", { leadUserId: ids.user("F") })));
    const screen = value(
      await writtenMidRead(
        "admin_events",
        "update admin_change_requests set status = 'rejected'",
        () => a.blockedPageData(),
      ),
    );
    expect(screen.e).toMatchObject([{ change: { kind: "team" } }]);
  });

  it("읽는 사이에 팀 이름이 바뀌어도 「사람」 화면은 읽기 시작한 때의 모습이다", async () => {
    const a = await load();
    login("A");
    const before = value(await a.peoplePageData());
    // 역할 표에서 세운다. 팀 목록은 그 뒤에 읽는다.
    const after = value(
      await writtenMidRead("roles", "update teams set name = name || '!'", () => a.peoplePageData()),
    );
    expect(after.teams).toEqual(before.teams);
  });
});

describe("아이디와 비밀번호", () => {
  const PASSWORD = "정해 준 비밀번호 9";

  it("사람 칸의 아이디는 다듬어 저장하고, 비우면 지우고, 안 보내면 그대로", async () => {
    const a = await load();
    login("A");
    const save = async (over: object) => a.savePersonAction(await form("B", over));
    expect(await save({ loginId: " Bee.1 " })).toMatchObject({ data: { status: "saved" } });
    expect((await row("B")).loginId).toBe("bee.1");
    expect(await save({ loginId: "BEE.1" })).toEqual({ ok: true, data: { status: "unchanged" } });
    expect(await save({})).toEqual({ ok: true, data: { status: "unchanged" } });
    expect(await save({ loginId: "" })).toMatchObject({ data: { status: "saved" } });
    expect((await row("B")).loginId).toBeNull();
  });

  it("새 사람도 아이디와 함께 만든다", async () => {
    const a = await load();
    login("A");
    await a.savePersonAction({
      name: "새사람",
      teamId: ids.team("디자인"),
      active: true,
      roleIds: [ids.role("직원")],
      loginId: "newbie",
    });
    const [made] = await t.db.select().from(users).where(eq(users.loginId, "newbie"));
    expect(made!.name).toBe("새사람");
  });

  it("비밀번호 정하기: 권한 있는 사람만, 사람 화면은 해시를 내보내지 않는다", async () => {
    const a = await load();
    const input = { userId: ids.user("B"), password: PASSWORD };
    login("B");
    expect(await a.setPasswordAction(input)).toEqual({ ok: false, code: "FORBIDDEN" });
    login("A");
    expect(await a.setPasswordAction(input)).toEqual({ ok: true, data: null });
    expect((await row("B")).passwordHash).toMatch(/^scrypt\$/);
    expect(JSON.stringify(await a.peoplePageData())).not.toContain("scrypt");
  });
});

describe("사람 화면의 「비밀번호 정하기」", () => {
  it("서버가 받아 줄 사람에게만 켠다", async () => {
    const [hr] = await t.db.insert(roles).values({ name: "인사" }).returning();
    await t.sql`insert into role_capabilities
      values (${hr!.id}, 'settings.people'), (${hr!.id}, 'expense.create')`;
    await t.db.insert(userRoles).values({ userId: ids.user("B"), roleId: hr!.id });
    const a = await load();
    const allowed = async (by: string) => {
      login(by);
      const screen = await a.peoplePageData();
      if (!screen.ok) throw new Error(screen.code);
      return screen.data.people.filter((p) => p.canSetPassword).map((p) => p.name);
    };
    // A 는 전체 관리자, E 는 지급 권한이 있다.
    expect(await allowed("B")).toEqual(["B", "C", "D"]);
    expect(await allowed("A")).toEqual(["A", "B", "C", "D", "E"]);
  });
});
