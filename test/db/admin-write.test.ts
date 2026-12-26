import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  adminChangeRequests,
  adminEvents,
  roles,
  settings,
  teams,
  userRoles,
  users,
} from "../../db/schema";
import { loadActor } from "../../src/flow/access";
import {
  adminWrite,
  previewAdminChange,
  revertAdminEvent,
  setPassword,
} from "../../src/flow/admin";
import type { AdminChange } from "../../src/flow/admin-apply";
import { actorFromToken, login } from "../../src/flow/login";
import { deactivate, dropCapability, setSelfHandling } from "../helpers/admin";
import { buildCompany, type Ids } from "../helpers/build-company";
import type { CompanyKey } from "../helpers/companies";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { addMs } from "../../src/time";

const clock = fixedClock("2026-12-24T03:00:00Z");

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
const actor = (name: string) => loadActor(t.db, ids.user(name));
const write = async (name: string, change: AdminChange) =>
  adminWrite(t.db, await actor(name), change, clock);
const preview = async (name: string, change: AdminChange) =>
  previewAdminChange(t.db, await actor(name), change);

/** version 은 늘 지금 값. */
const userRow = async (name: string) => {
  const [row] = await t.db.select().from(users).where(eq(users.id, ids.user(name)));
  return row!;
};
const rolesOf = async (name: string) =>
  (await t.db.select().from(userRoles).where(eq(userRoles.userId, ids.user(name))))
    .map((r) => r.roleId)
    .sort((a, b) => a - b);
const off = async (name: string): Promise<AdminChange> => ({
  kind: "user",
  op: "update",
  id: ids.user(name),
  version: (await userRow(name)).version,
  active: false,
});
const grant = async (name: string, roleNames: string[]): Promise<AdminChange> => ({
  kind: "grant",
  userId: ids.user(name),
  version: (await userRow(name)).version,
  roleIds: roleNames.map((r) => ids.role(r)),
});
const addRole = async (name: string, userName: string) => {
  await t.db
    .insert(userRoles)
    .values({ userId: ids.user(userName), roleId: ids.role(name) });
};
const lead = async (teamName: string, userName: string | null): Promise<AdminChange> => {
  const [team] = await t.db.select().from(teams).where(eq(teams.id, ids.team(teamName)));
  return {
    kind: "team",
    op: "update",
    id: team!.id,
    version: team!.version,
    leadUserId: userName === null ? null : ids.user(userName),
  };
};
const selfSwitch = (version: number, enabled = true): AdminChange => ({
  kind: "company",
  key: "self_handling",
  version,
  value: { enabled },
});
const counts = async () => ({
  events: (await t.db.select().from(adminEvents)).length,
  requests: (await t.db.select().from(adminChangeRequests)).length,
});
const lastEvent = async () => (await t.db.select().from(adminEvents).orderBy(adminEvents.id)).at(-1)!;

describe("기록·version·능력", () => {
  beforeEach(() => build("c1"));

  it("쓰기는 admin_events 한 줄을 남긴다", async () => {
    const done = await write("A", {
      kind: "user",
      op: "update",
      id: ids.user("B"),
      version: 1,
      name: " 비 ",
    });
    expect(done).toMatchObject({ status: "saved", alone: false });
    expect(await counts()).toEqual({ events: 1, requests: 0 });
    expect(await lastEvent()).toMatchObject({
      kind: "user",
      actorId: ids.user("A"),
      target: `user:${ids.user("B")}`,
      before: { name: "B", version: 1 },
      after: { name: "비", version: 2 },
      at: clock.now(),
    });
  });

  it("version 이 다르면 CONFLICT, 아무것도 안 바뀜", async () => {
    await expect(
      write("A", { kind: "user", op: "update", id: ids.user("B"), version: 2, name: "x" }),
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect((await userRow("B")).name).toBe("B");
    expect(await counts()).toEqual({ events: 0, requests: 0 });
  });

  it("settings.* 가 없으면 FORBIDDEN", async () => {
    await expect(write("B", await off("C"))).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(write("B", selfSwitch(0))).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("actor 가 들고 온 능력이 아니라 지금 능력을 본다", async () => {
    const stale = await actor("A");
    await t.db.delete(userRoles).where(eq(userRoles.userId, ids.user("A")));
    await expect(adminWrite(t.db, stale, await off("B"), clock)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });
});

describe("settings.people 만 가진 사람", () => {
  beforeEach(async () => {
    await build("c1");
    const [hr] = await t.db.insert(roles).values({ name: "인사" }).returning();
    await t.sql`insert into role_capabilities values (${hr!.id}, 'settings.people')`;
    await t.db.insert(userRoles).values({ userId: ids.user("B"), roleId: hr!.id });
    await t.db
      .insert(settings)
      .values({ key: "default_role_id", value: ids.role("직원") });
  });

  it("grant 는 못 한다", async () => {
    await expect(write("B", await grant("C", ["직원"]))).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("기본 역할로만 사람을 만들 수 있다", async () => {
    const create = (roleName: string): AdminChange => ({
      kind: "user",
      op: "create",
      name: "새사람",
      teamId: ids.team("디자인"),
      roleIds: [ids.role(roleName)],
    });
    await expect(write("B", create("관리자"))).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await write("B", create("직원"))).toMatchObject({ status: "saved" });
  });

  it("자기를 팀장으로 지정하면 관리자의 승인이 필요하다", async () => {
    expect(await write("B", await lead("디자인", "B"))).toMatchObject({ status: "requested" });
    const [team] = await t.db.select().from(teams).where(eq(teams.id, ids.team("디자인")));
    expect(team!.leadUserId).toBe(ids.user("A"));
  });
});

describe("마지막 열쇠", () => {
  beforeEach(() => build("c1"));

  it("혼자 남은 관리자는 자기를 비활성으로 못 돌린다", async () => {
    await expect(write("A", await off("A"))).rejects.toMatchObject({ code: "LAST_KEY" });
    expect((await userRow("A")).active).toBe(true);
    expect(await counts()).toEqual({ events: 0, requests: 0 });
  });

  it("혼자 남은 관리자는 자기 관리자 역할을 못 뺀다", async () => {
    await expect(write("A", await grant("A", ["직원"]))).rejects.toMatchObject({
      code: "LAST_KEY",
    });
    expect(await rolesOf("A")).toEqual([ids.role("관리자")]);
  });
});

describe("두 사람 규칙(c2)", () => {
  beforeEach(() => build("c2"));
  const requested = async (name: string, change: AdminChange) => {
    expect(await write(name, change)).toMatchObject({ status: "requested" });
  };

  it("동시에 서로를 비활성으로 돌리면 둘 다 요청만 되고 아무도 안 바뀐다", async () => {
    const changes = [await off("F"), await off("인사팀장")];
    const results = await Promise.all([
      write("인사팀장", changes[0]!),
      write("F", changes[1]!),
    ]);
    expect(results.map((r) => r.status)).toEqual(["requested", "requested"]);
    expect((await userRow("F")).active && (await userRow("인사팀장")).active).toBe(true);
  });

  it("동시에 각자 자기를 비활성으로 돌리면 하나만 되고 하나는 LAST_KEY", async () => {
    const changes = [await off("F"), await off("인사팀장")];
    const results = await Promise.allSettled([
      write("F", changes[0]!),
      write("인사팀장", changes[1]!),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const failed = results.find((r) => r.status === "rejected")!;
    expect(failed).toMatchObject({ reason: { code: "LAST_KEY" } });
    const active = [(await userRow("F")).active, (await userRow("인사팀장")).active];
    expect(active.filter(Boolean)).toHaveLength(1);
  });

  it("민감 능력이 늘면 requested, 역할은 그대로, 기록 request", async () => {
    const before = await rolesOf("F");
    await requested("F", await grant("F", ["직원", "관리자", "재무검토", "재무담당"]));
    expect(await rolesOf("F")).toEqual(before);
    expect(await counts()).toEqual({ events: 1, requests: 1 });
    expect(await lastEvent()).toMatchObject({ kind: "request", actorId: ids.user("F") });
  });

  it("어느 단계에도 안 쓰는 민감 능력만 늘어도 requested", async () => {
    const [viewer] = await t.db.insert(roles).values({ name: "계좌 보기" }).returning();
    await t.sql`insert into role_capabilities values (${viewer!.id}, 'expense.view_account')`;
    await requested("인사팀장", {
      kind: "grant",
      userId: ids.user("인사팀장"),
      version: 1,
      roleIds: [ids.role("직원"), ids.role("관리자"), viewer!.id],
    });
  });

  it("자기를 다른 팀 팀장으로 → requested", async () => {
    await requested("F", await lead("개발1", "F"));
  });

  it("능력 없는 승인 역할을 받아도 requested", async () => {
    await t.sql`delete from role_capabilities where role_id = ${ids.role("대체 승인")}`;
    await t.sql`update route_steps set role_id = ${ids.role("대체 승인")}
      where assignee_kind = 'role' and not is_pay`;
    await requested("F", await grant("F", ["직원", "관리자", "재무검토", "대체 승인"]));
  });

  it("다른 관리자를 비활성으로 돌려 혼자 남으면 requested", async () => {
    await requested("F", await off("인사팀장"));
  });

  it("다른 관리자의 관리자 역할을 빼서 혼자 남으면 requested", async () => {
    await requested("F", await grant("인사팀장", ["직원"]));
  });

  it("관리자가 셋이면 한 명을 빼는 것은 바로 저장", async () => {
    await addRole("관리자", "Q");
    expect(await write("F", await off("인사팀장"))).toMatchObject({ status: "saved" });
  });

  it("다른 유일한 대체 승인자를 비활성으로 → 자기 건이 본인 처리가 되면 requested", async () => {
    await deactivate(t.db, ids.user("Q"));
    await setSelfHandling(t.db, true);
    await t.sql`delete from role_capabilities where role_id = ${ids.role("재무검토")}
      and capability = 'expense.backup_approve'`;
    await addRole("대체 승인", "P");
    // F 본인 건의 승인자는 P 뿐이다.
    await requested("F", await off("P"));
  });

  it("H 를 비활성(자기 것이 늘지 않음) → saved", async () => {
    expect(await write("F", await off("H"))).toMatchObject({ status: "saved", alone: false });
  });

  it("스위치를 켜도 자기 것이 늘지 않으면 saved, alone=false", async () => {
    expect(await write("F", selfSwitch(0))).toMatchObject({ status: "saved", alone: false });
  });
});

describe("본인 처리 자격은 승인·지급을 따로", () => {
  it("지급이 막힌 채 본인 승인만 가능해지는 변경도 requested", async () => {
    await build("c1");
    // 역할만 관리하는 둘째 관리자를 두고, 대표에게서 지급 능력을 뺀다.
    const [keeper] = await t.db.insert(roles).values({ name: "설정" }).returning();
    await t.sql`insert into role_capabilities values (${keeper!.id}, 'settings.roles')`;
    await t.db.insert(userRoles).values({ userId: ids.user("D"), roleId: keeper!.id });
    await dropCapability(t.db, ids.role("관리자"), "pay");
    await setSelfHandling(t.db, true);
    expect(await write("A", await off("E"))).toMatchObject({ status: "requested" });
    expect((await userRow("E")).active).toBe(true);
  });
});

describe("혼자 바꿈", () => {
  it("c1: E 를 비활성 → A 본인 처리가 늘지만 다른 보유자 0명 → saved, alone=true", async () => {
    await build("c1");
    await write("A", selfSwitch(0));
    expect(await write("A", await off("E"))).toMatchObject({ status: "saved", alone: true });
    expect(await lastEvent()).toMatchObject({ alone: true });
  });

  it("c4: Z 가 스위치를 켜면 saved, alone=true", async () => {
    await build("c4");
    expect(await write("Z", selfSwitch(0))).toMatchObject({ status: "saved", alone: true });
    expect(await counts()).toEqual({ events: 1, requests: 0 });
  });
});

describe("회사 설정", () => {
  beforeEach(() => build("c4"));

  it("version 은 없는 줄이 0, 저장할 때마다 +1, 다르면 CONFLICT", async () => {
    await write("Z", selfSwitch(0));
    await expect(write("Z", selfSwitch(0, false))).rejects.toMatchObject({ code: "CONFLICT" });
    await write("Z", selfSwitch(1, false));
    const rows = await t.db.select().from(settings).where(eq(settings.key, "self_handling"));
    expect(rows).toMatchObject([{ value: { enabled: false }, version: 2 }]);
  });

  it("회사 이름", async () => {
    await write("Z", { kind: "company", key: "company_name", version: 1, value: " 새 이름 " });
    const [row] = await t.db.select().from(settings).where(eq(settings.key, "company_name"));
    expect(row).toMatchObject({ value: "새 이름", version: 2 });
  });
});

describe("사람·팀 검증", () => {
  beforeEach(() => build("c1"));
  const create = (name: string, teamId = ids.team("디자인")): AdminChange => ({
    kind: "user",
    op: "create",
    name,
    teamId,
    roleIds: [ids.role("직원")],
  });

  it.each(["", "   ", "가".repeat(51)])("이름 %j 은 거부", async (name) => {
    await expect(write("A", create(name))).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it.each(["가", "가".repeat(50)])("이름 %j 은 된다", async (name) => {
    expect(await write("A", create(name))).toMatchObject({ status: "saved" });
  });

  it.each([0, -1, 1.5, 999, 2_147_483_648])("팀 id %s 은 거부", async (teamId) => {
    await expect(write("A", create("새", teamId))).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
    expect(await counts()).toEqual({ events: 0, requests: 0 });
  });

  it.each([0, -1, 1.5, 999])("역할 id %s 은 거부", async (roleId) => {
    await expect(
      write("A", { kind: "grant", userId: ids.user("B"), version: 1, roleIds: [roleId] }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
  });

  it("같은 팀 이름은 거부", async () => {
    await expect(
      write("A", { kind: "team", op: "create", name: "디자인", leadUserId: null }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT", field: "같은 이름의 팀이 있어요." });
  });

  it("비활성인 사람은 팀장이 못 된다", async () => {
    await deactivate(t.db, ids.user("B"));
    await expect(write("A", await lead("디자인", "B"))).rejects.toMatchObject({
      code: "INVALID_INPUT",
    });
  });

  it("사람이 있는 팀은 못 지우고, 빈 팀은 지운다", async () => {
    await expect(
      write("A", { kind: "team", op: "delete", id: ids.team("디자인"), version: 1 }),
    ).rejects.toMatchObject({ field: "사람이 있는 팀은 지울 수 없어요." });
    await write("A", { kind: "team", op: "create", name: "빈 팀", leadUserId: null });
    const [made] = await t.db.select().from(teams).where(eq(teams.name, "빈 팀"));
    await write("A", { kind: "team", op: "delete", id: made!.id, version: 1 });
    expect(await t.db.select().from(teams)).toHaveLength(2);
  });
});

describe("미리보기", () => {
  beforeEach(() => build("c1"));

  it("아무것도 쓰지 않고, E 비활성이면 A 가 NO_BACKUP", async () => {
    const seen = await preview("A", await off("E"));
    expect(seen.cannotSubmit).toMatchObject([{ userId: ids.user("A"), reason: "NO_BACKUP" }]);
    expect(seen.losses.map((l) => l.userId)).toEqual([ids.user("E")]);
    expect(seen.lastKeyLost).toBe(false);
    expect((await userRow("E")).active).toBe(true);
    expect(await counts()).toEqual({ events: 0, requests: 0 });
  });

  it("마지막 열쇠는 던지지 않고 알려 준다", async () => {
    expect(await preview("A", await off("A"))).toMatchObject({ lastKeyLost: true });
    expect((await userRow("A")).active).toBe(true);
  });

  it("팀장이 비는 팀과 팀원 수, 자기 권한 증가", async () => {
    expect((await preview("A", await lead("디자인", null))).teamLeadEmptied).toEqual([
      { teamId: ids.team("디자인"), members: 3 },
    ]);
    await write("A", selfSwitch(0));
    expect((await preview("A", await off("E"))).selfGrowth).toBe(true);
  });
});

describe("되돌리기", () => {
  beforeEach(() => build("c1"));

  it("before 로 다시 쓰고 새 기록을 남긴다", async () => {
    const done = await write("A", await grant("B", ["경영지원"]));
    expect(done.status).toBe("saved");
    const first = await lastEvent();
    await revertAdminEvent(t.db, await actor("A"), first.id, clock);
    expect(await rolesOf("B")).toEqual([ids.role("직원")]);
    expect(await counts()).toEqual({ events: 2, requests: 0 });
  });

  it("그 뒤에 또 바뀐 대상은 CONFLICT", async () => {
    await write("A", await grant("B", ["경영지원"]));
    const first = await lastEvent();
    await write("A", await grant("B", ["직원", "경영지원"]));
    await expect(revertAdminEvent(t.db, await actor("A"), first.id, clock)).rejects.toMatchObject({
      code: "CONFLICT",
    });
  });
});

describe("화면용 미리보기", () => {
  it("낼 수 없는 사람은 이 변경으로 새로 생기는 사람만", async () => {
    await build("c1");
    // 디자인 팀장을 비우면 B·C·D 가 낼 수 없게 된다.
    const emptied = await preview("A", await lead("디자인", null));
    expect(emptied.cannotSubmit.map((b) => b.userId)).toContain(ids.user("B"));
    await write("A", await lead("디자인", null));
    // 이미 막혀 있던 사람은 다른 변경의 미리보기에 다시 나오지 않는다.
    const rename = await preview("A", {
      kind: "user",
      op: "update",
      id: ids.user("B"),
      version: 1,
      name: "비",
    });
    expect(rename.cannotSubmit).toEqual([]);
  });

  it("승인해 줄 다른 사람이 있을 때만 needsApproval", async () => {
    await build("c2");
    const asks = await preview("F", await lead("영업1", "F"));
    expect(asks).toMatchObject({ selfGrowth: true, needsApproval: true });

    await t.clear();
    await build("c4");
    const alone = await preview("Z", selfSwitch(0));
    expect(alone).toMatchObject({ selfGrowth: true, needsApproval: false });
  });
});

describe("로그인 아이디와 비밀번호", () => {
  beforeEach(() => build("c1"));
  const PASSWORD = "정해 준 비밀번호 9";
  const rename = async (name: string, loginId: string): Promise<AdminChange> => ({
    kind: "user",
    op: "update",
    id: ids.user(name),
    version: (await userRow(name)).version,
    loginId,
  });
  const set = async (by: string, name: string, password = PASSWORD) =>
    setPassword(t.db, await actor(by), { userId: ids.user(name), password }, clock);
  const enter = (loginId: string, password = PASSWORD) =>
    login(t.db, { loginId, password }, clock);

  it("아이디는 소문자로 저장하고, 겹치면 안내, 틀린 모양은 이유를 알린다", async () => {
    await write("A", await rename("B", " Kim.A "));
    expect((await userRow("B")).loginId).toBe("kim.a");
    await expect(write("A", await rename("A", "KIM.A"))).rejects.toMatchObject({
      code: "INVALID_INPUT",
      field: "같은 아이디를 쓰는 사람이 있어요.",
    });
    await expect(write("A", await rename("B", "a b"))).rejects.toMatchObject({
      field: "아이디는 영문·숫자·._- 3~32자예요.",
    });
    // 자기 아이디를 그대로 두는 저장은 겹침이 아니다.
    await expect(write("A", await rename("B", "kim.a"))).resolves.toMatchObject({
      status: "saved",
    });
  });

  it("비밀번호를 정하면 그 사람으로 로그인되고, 잠금이 풀리고, 옛 세션이 끊긴다", async () => {
    await write("A", await rename("B", "bee"));
    await set("A", "B", "처음 비밀번호 1");
    const old = await enter("bee", "처음 비밀번호 1");
    await t.db
      .update(users)
      .set({ failedLogins: 5, lockedUntil: addMs(clock.now(), 60_000) })
      .where(eq(users.id, ids.user("B")));
    await set("A", "B");
    await expect(actorFromToken(t.db, old.token, clock)).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });
    await expect(enter("bee")).resolves.toHaveProperty("token");
  });

  it("기록에는 누가 누구의 것을 정했는지만 남고 값·해시는 어디에도 없다", async () => {
    await set("A", "B");
    const events = await t.db.select().from(adminEvents);
    expect(events).toMatchObject([
      {
        kind: "password",
        actorId: ids.user("A"),
        target: `user:${ids.user("B")}`,
        before: null,
        after: null,
        impact: null,
      },
    ]);
    await write("A", await rename("B", "bee"));
    const all = JSON.stringify(await t.db.select().from(adminEvents));
    expect(all).not.toContain(PASSWORD);
    expect(all).not.toContain("scrypt");
  });

  it("사람 관리 권한이 없으면 FORBIDDEN, 짧으면 이유, 없는 사람이면 거부", async () => {
    await expect(set("B", "A")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(set("A", "B", "짧아요")).rejects.toMatchObject({
      field: "비밀번호는 8자부터예요.",
    });
    await expect(
      setPassword(t.db, await actor("A"), { userId: 999, password: PASSWORD }, clock),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(await t.db.select().from(adminEvents)).toEqual([]);
  });

  it("아이디 바꾼 것을 되돌리면 전 아이디로 돌아간다", async () => {
    const before = (await userRow("B")).loginId;
    const saved = await write("A", await rename("B", "bee"));
    if (saved.status !== "saved") throw new Error(saved.status);
    await revertAdminEvent(t.db, await actor("A"), saved.eventId, clock);
    expect((await userRow("B")).loginId).toBe(before);
  });
});

describe("남의 아이디·비밀번호를 정할 수 있는 범위", () => {
  beforeEach(async () => {
    await build("c1");
    // B 는 사람 관리만 하는 인사 담당.
    const [hr] = await t.db.insert(roles).values({ name: "인사" }).returning();
    await t.sql`insert into role_capabilities
      values (${hr!.id}, 'settings.people'), (${hr!.id}, 'expense.create')`;
    await t.db.insert(userRoles).values({ userId: ids.user("B"), roleId: hr!.id });
  });
  const set = async (by: string, name: string) =>
    setPassword(
      t.db,
      await actor(by),
      { userId: ids.user(name), password: "정해 준 비밀번호 9" },
      clock,
    );
  const rename = async (name: string, loginId: string | null): Promise<AdminChange> => ({
    kind: "user",
    op: "update",
    id: ids.user(name),
    version: (await userRow(name)).version,
    loginId,
  });
  const forbidden = { code: "FORBIDDEN" };
  /** 비밀번호·아이디(저장·미리보기·지우기)가 모두 막히고 아무것도 안 바뀐다. */
  const refused = async (by: string, name: string) => {
    const before = await userRow(name);
    await expect(set(by, name)).rejects.toMatchObject(forbidden);
    for (const loginId of ["taken-over", null]) {
      await expect(write(by, await rename(name, loginId))).rejects.toMatchObject(forbidden);
      await expect(preview(by, await rename(name, loginId))).rejects.toMatchObject(forbidden);
    }
    expect(await userRow(name)).toEqual(before);
  };

  it("사람 관리만 하는 사람은 전체 관리자의 것을 못 정한다", () => refused("B", "A"));

  it("나에게 없는 능력을 가진 사람의 것도 못 정한다", () => refused("B", "E"));

  it("비활성으로 바꿔 둔 관리자도 마찬가지다(되살려 들어갈 수 있다)", async () => {
    await deactivate(t.db, ids.user("A"));
    await refused("B", "A");
  });

  it("열쇠 관리자의 것은 다른 열쇠 관리자도 못 정한다", async () => {
    await addRole("관리자", "C");
    await refused("A", "C");
  });

  it("내 것은 정할 수 있다", async () => {
    await expect(set("A", "A")).resolves.toBeUndefined();
    await expect(write("A", await rename("A", "boss"))).resolves.toMatchObject({ status: "saved" });
    await expect(set("B", "B")).resolves.toBeUndefined();
  });

  it("내 능력 안의 사람 것은 정할 수 있다", async () => {
    await expect(set("B", "C")).resolves.toBeUndefined();
    await expect(write("B", await rename("C", "cee"))).resolves.toMatchObject({ status: "saved" });
  });

  it("아이디를 안 바꾸는 저장과 되돌리기는 막지 않는다", async () => {
    const { version } = await userRow("A");
    const saved = await write("B", {
      kind: "user",
      op: "update",
      id: ids.user("A"),
      version,
      name: "새 이름",
      loginId: (await userRow("A")).loginId,
    });
    if (saved.status !== "saved") throw new Error(saved.status);
    await expect(
      revertAdminEvent(t.db, await actor("B"), saved.eventId, clock),
    ).resolves.toMatchObject({ status: "saved" });
  });
});
