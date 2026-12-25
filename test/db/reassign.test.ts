/** 담당 바꾸기: 기록 INSERT 트리거만 actor 를 바꾸고, 받는 사람은 step_qualified 하나로 본다(지출 §4-5). */
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approvalEvents, approvalSteps, userRoles } from "../../db/schema";
import { reassignAction } from "../../src/flow/action";
import { blockedList } from "../../src/flow/blocked";
import type { Actor } from "../../src/flow/permissions";
import { getExpense, listInbox } from "../../src/flow/queries";
import { transition, type TransitionInput } from "../../src/flow/transition";
import type { Action } from "../../src/flow/machine";
import { deactivate, dropCapability, setSelfHandling, unassign } from "../helpers/admin";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { approveAll, draft } from "../helpers/flow";

const clock = fixedClock("2026-12-24T03:00:00Z");

let t: Awaited<ReturnType<typeof openTestDb>>;
let other: Awaited<ReturnType<typeof openTestDb>>;
let u: Awaited<ReturnType<typeof t.reset>>;

beforeAll(async () => {
  t = await openTestDb();
  other = await openTestDb();
});
afterAll(async () => {
  await t.sql.end();
  await other.sql.end();
});
beforeEach(async () => {
  u = await t.reset();
});

async function submitted(author: Actor = u.member) {
  const e = await draft(t.db, author, clock);
  await e.run(author, "submit");
  return e;
}
async function approved(author: Actor = u.member) {
  const e = await submitted(author);
  await approveAll(t.db, e);
  return e;
}
const stepsOf = (expenseId: number) =>
  t.db
    .select()
    .from(approvalSteps)
    .where(eq(approvalSteps.expenseId, expenseId))
    .orderBy(asc(approvalSteps.seq));
const actors = async (expenseId: number) => (await stepsOf(expenseId)).map((s) => s.actorId);
const events = (expenseId: number) =>
  t.db
    .select({
      kind: approvalEvents.kind,
      actorId: approvalEvents.actorId,
      fromActorId: approvalEvents.fromActorId,
      toActorId: approvalEvents.toActorId,
    })
    .from(approvalEvents)
    .innerJoin(approvalSteps, eq(approvalSteps.id, approvalEvents.stepId))
    .where(eq(approvalSteps.expenseId, expenseId))
    .orderBy(asc(approvalEvents.id));
const grant = (userId: number, role: string) =>
  t.db.insert(userRoles).values({ userId, roleId: u.ids.role(role) });
const detail = (id: number, actor: Actor) => t.db.transaction((tx) => getExpense(tx, actor, id));

describe("담당 바꾸기", () => {
  it("비활성이 된 담당자의 승인 단계를 대체 승인자에게 넘기면 그 사람이 승인한다", async () => {
    await grant(u.other.id, "관리자");
    const e = await submitted();
    await deactivate(t.db, u.lead.id);
    await e.run(u.admin, "reassign", { toUserId: u.other.id });
    expect((await actors(e.id))[0]).toBe(u.other.id);
    await e.run(u.other, "approve");
    expect(await events(e.id)).toEqual([
      { kind: "reassign", actorId: u.admin.id, fromActorId: u.lead.id, toActorId: u.other.id },
      { kind: "approved", actorId: u.other.id, fromActorId: null, toActorId: null },
    ]);
  });

  it("지급 단계는 pay 가진 작성자 아닌 사람에게만 넘긴다", async () => {
    const e = await approved();
    await expect(e.run(u.admin, "reassign", { toUserId: u.lead.id })).rejects.toMatchObject({
      code: "STEP_NOT_QUALIFIED",
      field: "toUserId",
    });
    await e.run(u.admin, "reassign", { toUserId: u.admin.id });
    await e.run(u.admin, "pay");
    expect((await detail(e.id, u.admin)).status).toBe("paid");
  });

  it.each([
    ["지금 담당자", () => u.officer.id, "INVALID_INPUT"],
    ["없는 사람", () => 9999, "STEP_NOT_QUALIFIED"],
    ["빈 값", () => undefined, "INVALID_INPUT"],
  ])("받는 사람이 %s 면 거부", async (_name, to, code) => {
    const e = await approved();
    await expect(e.run(u.admin, "reassign", { toUserId: to() })).rejects.toMatchObject({
      code,
      field: "toUserId",
    });
  });

  describe("작성자에게 넘기기", () => {
    /** 경영관리(pay)가 낸 건. 지급 담당은 다른 pay 보유자인 관리자다. */
    async function own(selfHandling: boolean) {
      await setSelfHandling(t.db, selfHandling);
      const e = await approved(u.officer);
      expect((await actors(e.id)).at(-1)).toBe(u.admin.id);
      return e;
    }
    const give = (e: Awaited<ReturnType<typeof own>>) =>
      e.run(u.admin, "reassign", { toUserId: u.officer.id });
    const onlyAuthorPays = () => dropCapability(t.db, u.ids.role("관리자"), "pay");
    const refused = { code: "STEP_NOT_QUALIFIED" };

    it("스위치가 켜져 있고 맡을 다른 사람이 없으면 된다", async () => {
      const e = await own(true);
      await onlyAuthorPays();
      await give(e);
      await e.run(u.officer, "pay");
    });

    it("맡을 다른 사람이 있으면 안 된다", async () => {
      await expect(give(await own(true))).rejects.toMatchObject(refused);
    });

    it("스위치를 끄면 안 된다", async () => {
      const e = await own(true);
      await onlyAuthorPays();
      await setSelfHandling(t.db, false);
      await expect(give(e)).rejects.toMatchObject(refused);
    });

    it("꺼진 채 낸 회차는 뒤에 켜도 안 된다", async () => {
      const e = await own(false);
      await onlyAuthorPays();
      await setSelfHandling(t.db, true);
      await expect(give(e)).rejects.toMatchObject(refused);
    });
  });

  it("넘겨받은 승인자는 backup_approve 를 잃으면 STEP_NOT_QUALIFIED", async () => {
    await grant(u.other.id, "관리자");
    const e = await submitted();
    await e.run(u.admin, "reassign", { toUserId: u.other.id });
    await unassign(t.db, u.other.id, u.ids.role("관리자"));
    await expect(e.run(u.other, "approve")).rejects.toMatchObject({ code: "STEP_NOT_QUALIFIED" });
  });

  it("expense.manage 가 없으면 FORBIDDEN, 작성자인 관리자도 FORBIDDEN", async () => {
    const e = await submitted();
    for (const actor of [u.lead, u.member]) {
      await expect(e.run(actor, "reassign", { toUserId: u.admin.id })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
    }
    const mine = await submitted(u.admin);
    await expect(mine.run(u.admin, "reassign", { toUserId: u.other.id })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("넘긴 뒤 결재함·can(approve) 이 새 담당자에게 가고 옛 담당자에게서 빠진다", async () => {
    const e = await submitted();
    const inbox = async (actor: Actor) =>
      (await t.db.transaction((tx) => listInbox(tx, actor))).map((x) => x.id);
    const can = async (actor: Actor) => (await detail(e.id, actor)).actions.includes("approve");
    expect([await inbox(u.lead), await can(u.lead)]).toEqual([[e.id], true]);
    await e.run(u.admin, "reassign", { toUserId: u.admin.id });
    // 옛 담당자는 결재 줄에서 빠진다(지난 담당자가 보는 범위는 계획 B 과제 5).
    expect(await inbox(u.lead)).toEqual([]);
    await expect(e.run(u.lead, "approve")).rejects.toMatchObject({ name: "AppError" });
    expect([await inbox(u.admin), await can(u.admin)]).toEqual([[e.id], true]);
  });

  it("막힌 곳 ⓑ는 넘겨받을 수 있는 사람을 함께 준다", async () => {
    const going = await submitted();
    await deactivate(t.db, u.lead.id);
    const list = await t.db.transaction((tx) => blockedList(tx, clock));
    // 비활성이 된 팀장 대신, 대체 승인 능력이 있는 경영관리와 관리자가 받을 수 있다.
    expect(list.b).toMatchObject([{ expenseId: going.id, receivers: [u.officer.id, u.admin.id] }]);
  });

  it.each([0, -1, 2_147_483_648, 1.5, "1,000"])("toUserId %p 는 INVALID_INPUT", async (toUserId) => {
    expect(await reassignAction({ expenseId: 1, version: 1, toUserId })).toEqual({
      ok: false,
      code: "INVALID_INPUT",
      field: "toUserId",
    });
  });
});

/** 행 잠금을 기다리는 곳이 생길 때까지. */
async function waiting() {
  for (let i = 0; i < 500; i++) {
    const [row] = await t.sql`select count(*)::int as n from pg_locks where not granted`;
    if (row!.n > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("nobody is waiting");
}

describe("담당 바꾸기와 옛 담당자의 승인이 동시에 오면 하나만 된다", () => {
  type Call = [action: Action, who: () => Actor, input: () => Omit<TransitionInput, "version">];
  const reassign: Call = ["reassign", () => u.admin, () => ({ toUserId: u.admin.id })];
  const approve: Call = ["approve", () => u.lead, () => ({})];

  it.each([
    ["바꾸기가 먼저", reassign, approve],
    ["승인이 먼저", approve, reassign],
  ])("%s", async (_name, first, second) => {
    const e = await submitted();
    const call = (db: typeof t.db, [action, who, input]: Call, hold?: Promise<void>) =>
      db.transaction(async (tx) => {
        await transition(tx, e.id, action, who(), clock, { ...input(), version: e.version });
        await hold;
      });

    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const winner = call(t.db, first, gate);
    const loser = (async () => {
      // 먼저 것이 줄을 잠근 뒤에 시작한다.
      await new Promise((resolve) => setTimeout(resolve, 100));
      return call(other.db, second);
    })();
    const lost = expect(loser).rejects.toMatchObject({ code: "CONFLICT" });
    await waiting();
    release();
    await winner;
    await lost;
    expect(await events(e.id)).toHaveLength(1);
  });
});

describe("DB 가 직접 지키는 것", () => {
  const refused = (query: PromiseLike<unknown>, message: string) =>
    expect(query).rejects.toMatchObject({ cause: { message: expect.stringContaining(message) } });
  const insert = (stepId: number, actorId: number, fromActorId: number, toActorId: number) =>
    t.db
      .insert(approvalEvents)
      .values({ stepId, kind: "reassign", actorId, fromActorId, toActorId, at: clock.now() });

  it("approval_steps 를 직접 UPDATE·DELETE 하면 거부", async () => {
    const e = await submitted();
    const [first] = await stepsOf(e.id);
    const where = eq(approvalSteps.id, first!.id);
    for (const patch of [{ actorId: u.admin.id }, { seq: 9 }]) {
      await refused(t.db.update(approvalSteps).set(patch).where(where), "append-only");
    }
    await refused(t.db.delete(approvalSteps).where(where), "append-only");
  });

  it("기록을 직접 넣어도 조건을 모두 맞춰야 바뀐다", async () => {
    const e = await submitted();
    const [lead, officer] = await stepsOf(e.id);
    const { admin, lead: l, other: o, officer: f } = u;
    await refused(insert(lead!.id, o.id, l.id, admin.id), "needs expense.manage");
    await refused(insert(officer!.id, admin.id, f.id, admin.id), "not the current turn");
    await refused(insert(lead!.id, admin.id, o.id, admin.id), "from is not the current actor");
    await refused(insert(lead!.id, admin.id, l.id, o.id), "receiver is not qualified");
    await refused(insert(lead!.id, admin.id, l.id, l.id), "same actor");
    expect(await actors(e.id)).toEqual([l.id, f.id, f.id]);
    await insert(lead!.id, admin.id, l.id, admin.id);
    expect((await actors(e.id))[0]).toBe(admin.id);
    // 옛 from 을 다시 써도 거부(지출 §3-6).
    await refused(insert(lead!.id, admin.id, l.id, admin.id), "from is not the current actor");
  });

  it("끝난 건에는 넘기는 기록을 넣을 수 없다", async () => {
    const e = await submitted();
    const [lead] = await stepsOf(e.id);
    await e.run(u.lead, "reject", { comment: "x" });
    await refused(insert(lead!.id, u.admin.id, u.lead.id, u.admin.id), "not the current turn");
  });

  it("관리자라도 담당자가 아니면 승인 기록은 거부", async () => {
    const e = await submitted();
    const [lead] = await stepsOf(e.id);
    await refused(
      t.db
        .insert(approvalEvents)
        .values({ stepId: lead!.id, kind: "approved", actorId: u.admin.id, at: clock.now() }),
      "only the step actor",
    );
  });
});
