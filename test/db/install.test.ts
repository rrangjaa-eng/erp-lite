import { spawnSync } from "node:child_process";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  adminEvents,
  approvalRoutes,
  approvalSteps,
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
import { actorFromToken, login } from "../../src/flow/login";
import { createExpense, transition } from "../../src/flow/transition";
import { systemClock } from "../../src/time";
import { loadRoutes, validateRoutes } from "../../src/flow/routes";
import { deactivate } from "../helpers/admin";
import { fixedClock } from "../helpers/clock";
import { addMs } from "../../src/time";
import { DATABASE_URL, openTestDb } from "../helpers/db";
import { sample } from "../helpers/flow";

const clock = fixedClock("2026-12-24T03:00:00Z");
const env = { INSTALL_SECRET: "시험용-비밀" };
const input = {
  secret: env.INSTALL_SECRET,
  companyName: "예시 회사",
  teamName: "경영",
  adminName: "대표",
  adminLogin: "Boss",
  adminPassword: "첫 비밀번호 입니다",
};

let t: Awaited<ReturnType<typeof openTestDb>>;

beforeAll(async () => {
  t = await openTestDb();
});
afterAll(() => t.sql.end());
beforeEach(() => t.clear());

const run = (over: Partial<typeof input> & { trial?: boolean } = {}, environment: { INSTALL_SECRET?: string } = env) =>
  install(t.db, { ...input, ...over }, environment, clock);
const cli = (args: string[], stdin: string) =>
  spawnSync(
    "node",
    ["--experimental-transform-types", "--import", "./db/ts-resolve.mjs", "db/admin-cli.ts", ...args],
    { encoding: "utf8", input: stdin, env: { ...process.env, ...env, DATABASE_URL } },
  );
const rescue = (userId: number) => ({
  secret: env.INSTALL_SECRET,
  userId,
  password: "  다시 정한 비밀번호  ",
});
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

  it("관리자는 정한 아이디·비밀번호로 들어가고, 비밀번호는 기록에 없다", async () => {
    const { adminId } = await run();
    const entry = { loginId: "boss", password: input.adminPassword };
    const { token } = await login(t.db, entry, clock);
    expect((await actorFromToken(t.db, token, clock)).id).toBe(adminId);
    expect(await t.db.transaction(loginableKeyHolders)).toEqual([adminId]);
    const events = JSON.stringify(await t.db.select().from(adminEvents));
    expect(events).toContain("boss");
    expect(events).not.toContain(input.adminPassword);
    expect(events).not.toContain("scrypt");
  });

  it.each([
    ["adminLogin", { adminLogin: "a" }],
    ["adminPassword", { adminPassword: "짧아요" }],
    ["adminLogin", { adminLogin: "trial-lead", trial: true }],
  ])("%s 가 틀리면 아무것도 안 씀", async (field, over) => {
    await expect(run(over)).rejects.toMatchObject({ code: "INVALID_INPUT", field });
    expect(await counts()).toEqual(NOTHING);
  });

  it("--trial 이면 시험 직원·팀장·경영관리가 같은 비밀번호로 들어가고 결재가 막히지 않는다", async () => {
    await run({ trial: true });
    const people = await t.db.select().from(users).orderBy(users.id);
    expect(people.map((p) => [p.name, p.loginId])).toEqual([
      ["대표", "boss"],
      ["시험 직원", "trial-staff"],
      ["시험 팀장", "trial-lead"],
      ["시험 경영관리", "trial-finance"],
    ]);
    for (const { loginId } of people) {
      const entry = { loginId: loginId!, password: input.adminPassword };
      await expect(login(t.db, entry, clock)).resolves.toHaveProperty("token");
    }
    const [, staff, lead, officer] = people;
    const [team] = await t.db.select().from(teams);
    expect(team!.leadUserId).toBe(lead!.id);

    const author = await loadActor(t.db, staff!.id);
    const made = await t.db.transaction((tx) =>
      createExpense(tx, author, clock, { ...sample, evidenceDate: "2026-12-01" }),
    );
    await t.db.transaction((tx) =>
      transition(tx, made.id, "submit", author, clock, { version: made.version }),
    );
    const steps = await t.db.select().from(approvalSteps).orderBy(approvalSteps.seq);
    expect(steps.map((s) => [s.isPay, s.actorId])).toEqual([
      [false, lead!.id],
      [true, officer!.id],
    ]);
  });

  it("명령줄은 비밀값과 비밀번호를 표준 입력 두 줄로 받는다", async () => {
    const { stdout, stderr, status } = cli(
      [
        "install",
        ...["--company", "예시 회사", "--team", "경영", "--admin", "대표", "--login", "boss"],
        "--trial",
      ],
      `${env.INSTALL_SECRET}\r\n  띄어 쓴 비밀번호  \r\n`,
    );
    expect({ status, stderr }).toMatchObject({ status: 0 });
    expect(stdout + stderr).not.toContain("띄어 쓴 비밀번호");
    const entry = { loginId: "boss", password: "  띄어 쓴 비밀번호  " };
    await expect(login(t.db, entry, systemClock)).resolves.toHaveProperty("token");
    expect(await t.db.select().from(users)).toHaveLength(4);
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
    await recover(t.db, rescue(adminId), env, clock);
    expect(await t.db.transaction(loginableKeyHolders)).toEqual([adminId]);
    const events = await t.db.select().from(adminEvents).orderBy(adminEvents.id);
    expect(events.at(-1)).toMatchObject({ kind: "recover", actorId: null });
  });

  it("열쇠 역할이 없으면 「복구 관리자」를 만든다", async () => {
    const { adminId } = await run();
    await t.db.update(roles).set({ archivedAt: clock.now() });
    await recover(t.db, rescue(adminId), env, clock);
    expect((await t.db.select().from(roles)).map((r) => r.name)).toContain("복구 관리자");
  });

  it("비밀값이 틀리거나 없는 사람이면 거부", async () => {
    await run();
    await expect(
      recover(t.db, { ...rescue(1), secret: "틀림" }, env, clock),
    ).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    await expect(recover(t.db, rescue(999), env, clock)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });

  const NEW_PASSWORD = "  다시 정한 비밀번호  ";
  const enter = (loginId: string, password = NEW_PASSWORD) =>
    login(t.db, { loginId, password }, clock);

  it("새 비밀번호로 들어가게 하고 잠금·옛 세션을 푼다. 값은 기록에 없다", async () => {
    const { adminId } = await run();
    const old = await enter("boss", input.adminPassword);
    await t.db.update(users).set({ failedLogins: 5, lockedUntil: addMs(clock.now(), 60_000) });
    await recover(t.db, rescue(adminId), env, clock);
    await expect(actorFromToken(t.db, old.token, clock)).rejects.toMatchObject({
      code: "UNAUTHENTICATED",
    });
    await expect(enter("boss", input.adminPassword)).rejects.toMatchObject({
      code: "LOGIN_FAILED",
    });
    await expect(enter("boss")).resolves.toHaveProperty("token");
    const events = await t.db.select().from(adminEvents).orderBy(adminEvents.id);
    expect(events.at(-1)).toMatchObject({ kind: "recover", after: { loginId: "boss" } });
    expect(JSON.stringify(events)).not.toContain("다시 정한");
    expect(JSON.stringify(events)).not.toContain("scrypt");
  });

  it("아이디가 없는 사람은 --login 으로 받은 아이디를 준다", async () => {
    const { adminId } = await run();
    await t.db.update(users).set({ loginId: null, passwordHash: null });
    await recover(t.db, { ...rescue(adminId), loginId: " Rescue " }, env, clock);
    await expect(enter("rescue")).resolves.toHaveProperty("token");
  });

  it.each([
    ["비밀번호가 짧음", { password: "짧아요" }, false],
    ["아이디가 없는데 --login 도 없음", {}, true],
    ["이미 아이디가 있는데 --login", { loginId: "other" }, false],
    ["틀린 모양의 아이디", { loginId: "a b" }, true],
  ])("%s 이면 아무것도 안 바꾼다", async (_name, over, noLogin) => {
    const { adminId } = await run();
    if (noLogin) await t.db.update(users).set({ loginId: null });
    const before = await t.db.select().from(users);
    await expect(
      recover(t.db, { ...rescue(adminId), ...over }, env, clock),
    ).rejects.toMatchObject({ code: "INVALID_INPUT" });
    expect(await t.db.select().from(users)).toEqual(before);
    expect(await t.db.select().from(adminEvents)).toHaveLength(1);
  });

  it("명령줄은 비밀값과 새 비밀번호를 표준 입력 두 줄로 받는다", async () => {
    const { adminId } = await run();
    const { stdout, stderr, status } = cli(
      ["recover", String(adminId)],
      `${env.INSTALL_SECRET}\n${NEW_PASSWORD}\n`,
    );
    expect({ status, stderr }).toMatchObject({ status: 0 });
    expect(stdout).toContain("boss");
    expect(stdout + stderr).not.toContain("다시 정한");
    await expect(login(t.db, { loginId: "boss", password: NEW_PASSWORD }, systemClock))
      .resolves.toHaveProperty("token");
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
    expect(paid).toMatchObject({ count: 2, total: "2991500" });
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
