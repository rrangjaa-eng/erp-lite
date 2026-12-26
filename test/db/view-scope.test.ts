import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { roleCapabilities, roles, teams, userRoles } from "../../db/schema";
import { loadActor } from "../../src/flow/access";
import { blockedScreen } from "../../src/flow/blocked-screen";
import type { Capability } from "../../src/flow/capabilities";
import type { Actor } from "../../src/flow/permissions";
import { getExpense, listExpenses, revealAccount } from "../../src/flow/queries";
import { fixedClock } from "../helpers/clock";
import { DATABASE_URL, openTestDb } from "../helpers/db";
import { deactivate } from "../helpers/admin";
import { approveAll, draft, sample } from "../helpers/flow";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
  }),
}));

const clock = fixedClock("2026-12-24T03:00:00Z");
const NEXT = { ...sample, title: "고친 강의료", payeeBank: "신한은행", payeeAccountNo: "999999990000" };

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

const detail = (id: number, actor: Actor) => t.db.transaction((tx) => getExpense(tx, actor, id));
const list = (actor: Actor) => t.db.transaction((tx) => listExpenses(tx, actor));
const reveal = (id: number, actor: Actor, round?: number) =>
  t.db.transaction((tx) => revealAccount(tx, actor, id, round));
const notFound = { code: "NOT_FOUND" };
const forbidden = { code: "FORBIDDEN" };

/** 그 사람에게 능력만 가진 새 역할을 준다. */
async function grant(actor: Actor, ...caps: Capability[]) {
  const [role] = await t.db
    .insert(roles)
    .values({ name: `시험 ${actor.id} ${caps.join()}` })
    .returning();
  await t.db.insert(roleCapabilities).values(caps.map((capability) => ({ roleId: role!.id, capability })));
  await t.db.insert(userRoles).values({ userId: actor.id, roleId: role!.id });
  return loadActor(t.db, actor.id);
}

const setLead = (userId: number) =>
  t.db.update(teams).set({ leadUserId: userId }).where(eq(teams.id, u.ids.team("사업팀")));

const make = () => draft(t.db, u.member, clock);

/** 1회차를 반려한 뒤 고친다. */
async function rejectedAndEdited() {
  const e = await make();
  await e.run(u.member, "submit");
  await e.run(u.lead, "reject", { comment: "다시" });
  await e.run(u.member, "edit", { data: NEXT });
  return e;
}

/** 1회차는 팀장, 2회차는 「다른 팀원」이 팀장 단계를 맡는다. */
async function twoRounds() {
  const e = await rejectedAndEdited();
  await setLead(u.other.id);
  await e.run(u.member, "submit");
  return e;
}

describe("보는 범위", () => {
  it("한 번도 안 낸 초안은 작성자와 expense.manage 만 본다", async () => {
    const viewer = await grant(u.other, "expense.view_all");
    const e = await make();
    await expect(detail(e.id, viewer)).rejects.toMatchObject(notFound);
    await expect(detail(e.id, u.officer)).rejects.toMatchObject(notFound);
    expect(await list(viewer)).toEqual([]);
    expect((await detail(e.id, u.admin)).title).toBe("강의료");
    expect((await detail(e.id, u.member)).title).toBe("강의료");
  });

  it("expense.view_all 은 제출본만 보고 반려 뒤 고친 내용은 못 본다", async () => {
    const viewer = await grant(u.other, "expense.view_all");
    const e = await rejectedAndEdited();
    const seen = await detail(e.id, viewer);
    expect(seen).toMatchObject({ title: "강의료", payeeBank: "국민은행", payeeAccountNo: "***4821" });
    expect(await list(viewer)).toMatchObject([{ id: e.id, title: "강의료", payeeBank: "국민은행" }]);
    expect(JSON.stringify([seen, await list(viewer)])).not.toContain("고친");
    for (const actor of [u.member, u.admin]) {
      expect((await detail(e.id, actor)).title).toBe("고친 강의료");
      expect(await list(actor)).toMatchObject([{ title: "고친 강의료" }]);
    }
  });

  it("지난 회차 담당자는 자기 회차만 본다", async () => {
    const e = await twoRounds();
    await approveAll(t.db, e);
    await e.run(u.officer, "pay");
    const seen = await detail(e.id, u.lead);
    expect(seen.title).toBe("강의료");
    expect(seen.rounds.map((r) => r.round)).toEqual([1]);
    expect(new Set(seen.steps.map((s) => s.round))).toEqual(new Set([1]));
    expect(seen.events.map((x) => x.kind)).toEqual(["rejected"]);
    expect(seen.payments).toEqual([]);
    expect(seen.roundFiles).toEqual([]);
    expect(seen.amounts).toBeNull();
    expect(seen.actions).toEqual([]);
    expect(await list(u.lead)).toMatchObject([{ title: "강의료" }]);
    // 2회차 담당자는 1회차를 보지 못한다(참여하지 않았다).
    expect((await detail(e.id, u.other)).rounds.map((r) => r.round)).toEqual([2]);
  });

  it("막힌 곳의 제목도 볼 수 있는 회차의 것이다", async () => {
    const e = await twoRounds();
    const viewer = await grant(u.lead, "settings.tax");
    await deactivate(t.db, u.other.id);
    const titleFor = async (actor: Actor) => {
      const screen = await t.db.transaction((tx) => blockedScreen(tx, actor, clock));
      return screen.b.find((s) => s.expenseId === e.id)!.title;
    };
    expect(await titleFor(viewer)).toBe(sample.title);
    expect(await titleFor(u.admin)).toBe(NEXT.title);
  });

  it("넘겨준 담당자도 자기가 참여한 회차는 계속 본다", async () => {
    const e = await make();
    await e.run(u.member, "submit");
    await e.run(u.admin, "reassign", { toUserId: u.officer.id });
    expect((await detail(e.id, u.lead)).rounds.map((r) => r.round)).toEqual([1]);
    expect(await list(u.lead)).toHaveLength(1);
  });

  it("expense.manage 는 지금 내용과 모든 회차를 보지만 계좌 전체는 못 본다", async () => {
    const manager = await grant(u.other, "expense.manage");
    const e = await rejectedAndEdited();
    const seen = await detail(e.id, manager);
    expect(seen.title).toBe("고친 강의료");
    expect(seen.rounds.map((r) => r.round)).toEqual([1]);
    expect(seen.actions).not.toContain("view_account");
    await expect(reveal(e.id, manager)).rejects.toMatchObject(forbidden);
    await expect(reveal(e.id, manager, 1)).rejects.toMatchObject(forbidden);
    const fresh = await make();
    await expect(reveal(fresh.id, manager)).rejects.toMatchObject(forbidden);
  });

  it("view_account 보유자는 볼 수 있는 회차의 계좌만, 고치는 중인 계좌는 작성자만", async () => {
    const e = await rejectedAndEdited();
    expect((await reveal(e.id, u.officer)).accountNo).toBe(sample.payeeAccountNo);
    expect((await reveal(e.id, u.member)).accountNo).toBe(NEXT.payeeAccountNo);
    expect((await reveal(e.id, u.member, 1)).accountNo).toBe(sample.payeeAccountNo);
  });

  it("지급 담당이라서 보는 계좌는 이번 회차 것뿐이다", async () => {
    await setLead(u.other.id);
    const e = await make();
    await e.run(u.member, "submit");
    await e.run(u.other, "reject", { comment: "다시" });
    await e.run(u.member, "edit", { data: NEXT });
    await setLead(u.lead.id);
    await e.run(u.member, "submit");
    await approveAll(t.db, e);
    const payer = await grant(u.other, "pay");
    await e.run(u.admin, "reassign", { toUserId: payer.id });
    expect((await reveal(e.id, payer)).accountNo).toBe(NEXT.payeeAccountNo);
    expect((await reveal(e.id, payer, 2)).accountNo).toBe(NEXT.payeeAccountNo);
    await expect(reveal(e.id, payer, 1)).rejects.toMatchObject(forbidden);
  });

  it("볼 수 없는 회차 번호로 계좌를 부르면 NOT_FOUND", async () => {
    const e = await twoRounds();
    const viewer = await grant(u.lead, "expense.view_account");
    expect((await reveal(e.id, viewer, 1)).accountNo).toBe(sample.payeeAccountNo);
    await expect(reveal(e.id, viewer, 2)).rejects.toMatchObject(notFound);
    await expect(reveal(e.id, viewer)).rejects.toMatchObject(notFound);
    await expect(reveal(e.id, u.officer, 3)).rejects.toMatchObject(notFound);
    expect((await detail(e.id, viewer)).actions).not.toContain("view_account");
  });

  it.each([0, -1, 2_147_483_648, 1.5])("계좌 round %p 는 INVALID_INPUT", async (round) => {
    const a = await import("../../src/flow/action");
    const e = await make();
    await a.devLoginAction({ userId: u.member.id });
    expect(await a.revealAccountAction({ expenseId: e.id, round })).toMatchObject({
      code: "INVALID_INPUT",
      field: "round",
    });
  });

  it("목록에 있는 건만 상세가 열린다", async () => {
    const viewer = await grant(u.other, "expense.view_all");
    const a = await make();
    const b = await make();
    await b.run(u.member, "submit");
    for (const actor of [u.member, u.lead, u.officer, u.admin, viewer]) {
      const ids = new Set((await list(actor)).map((x) => x.id));
      for (const { id } of [a, b]) {
        const opened = await detail(id, actor).then(
          () => true,
          () => false,
        );
        expect(opened).toBe(ids.has(id));
      }
    }
  });
});
