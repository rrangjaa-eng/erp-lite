/** 지급·승인의 지키는 선: 취소한 승인, DB 지급 불변식, 지급 확정일, 관리자 쓰기와의 경합. */
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approvalEvents, approvalSteps, expenses, payments, settings, userRoles } from "../../db/schema";
import { runAdminChange } from "../../src/flow/admin";
import { loadActor } from "../../src/flow/access";
import { stuckSteps } from "../../src/flow/blocked";
import { getExpense, payQueue } from "../../src/flow/queries";
import { eligibleStepsOf } from "../../src/flow/resolve";
import { transition } from "../../src/flow/transition";
import { deactivate, dropCapability, setSelfHandling, unassign } from "../helpers/admin";
import { buildCompany } from "../helpers/build-company";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { approveAll, draft, KIND, sample, type ExpenseData } from "../helpers/flow";

const clock = fixedClock("2026-12-24T03:00:00Z");
const TODAY = "2026-12-24";
const TOMORROW = "2026-12-25";

let t: Awaited<ReturnType<typeof openTestDb>>;
let u: Awaited<ReturnType<typeof t.reset>>;

beforeAll(async () => {
  t = await openTestDb();
});
afterAll(() => t.sql.end());
beforeEach(async () => {
  u = await t.reset();
});

async function submitted(data: ExpenseData = sample) {
  const e = await draft(t.db, u.member, clock, data);
  await e.run(u.member, "submit");
  return e;
}
async function approved(data: ExpenseData = sample) {
  const e = await submitted(data);
  await approveAll(t.db, e);
  return e;
}
const stepsOf = (expenseId: number) =>
  t.db
    .select()
    .from(approvalSteps)
    .where(eq(approvalSteps.expenseId, expenseId))
    .orderBy(asc(approvalSteps.seq));

describe("취소한 승인은 끝난 단계가 아니다", () => {
  it("다시 처리할 단계로 자격·막힌 곳에 잡힌다", async () => {
    const e = await submitted();
    await e.run(u.lead, "approve");
    await e.run(u.lead, "cancel_approval");
    const [first] = await stepsOf(e.id);
    const eligible = await t.db.transaction((tx) => eligibleStepsOf(tx, u.lead.id));
    expect(eligible).toContain(`step:${first!.id}`);
    await deactivate(t.db, u.lead.id);
    expect(await t.db.transaction((tx) => stuckSteps(tx))).toContainEqual(
      expect.objectContaining({ expenseId: e.id, seq: 1 }),
    );
  });
});

describe("DB 지급 불변식", () => {
  const pay = (
    expenseId: number,
    more: Partial<typeof payments.$inferInsert> = {},
  ) =>
    t.db.insert(payments).values({
      expenseId,
      round: 1,
      vat: 0,
      withholding: 0,
      companyBorne: 0,
      payable: 1,
      taxInputs: {},
      formula: "-",
      payDate: TODAY,
      paidAt: clock.now(),
      paidBy: u.officer.id,
      ...more,
    });
  const refused = (query: PromiseLike<unknown>, message: string) =>
    expect(query).rejects.toMatchObject({ cause: { message: expect.stringContaining(message) } });
  const decide = (
    stepId: number,
    actorId: number,
    kind: (typeof approvalEvents.$inferInsert)["kind"],
    more: { fromActorId?: number; toActorId?: number } = {},
  ) =>
    t.db.insert(approvalEvents).values({
      stepId,
      actorId,
      kind,
      // 사유 필수 규칙(approval_events_reason)에 먼저 걸리지 않게 늘 채운다.
      comment: "x",
      at: clock.now(),
      ...more,
    });

  it("비활성인 사람의 지급은 거부", async () => {
    const e = await approved();
    await deactivate(t.db, u.officer.id);
    await refused(pay(e.id), "paid_by cannot pay");
  });

  it("pay 를 잃은 사람의 지급은 거부", async () => {
    const e = await approved();
    await dropCapability(t.db, u.ids.role("경영관리"), "pay");
    await refused(pay(e.id), "paid_by cannot pay");
  });

  it("지급 단계에는 승인 기록을 남길 수 없다", async () => {
    const e = await submitted();
    const payStep = (await stepsOf(e.id)).find((s) => s.isPay)!;
    await refused(decide(payStep.id, payStep.actorId, "approved"), "pay step cannot be approved");
  });

  it("결정 기록: 관리자 아닌 남이 rejected 를 넣으면 거부, 관리자는 된다", async () => {
    const e = await submitted();
    const [first] = await stepsOf(e.id);
    await refused(decide(first!.id, u.other.id, "rejected"), "only the step actor");
    await refused(decide(first!.id, u.admin.id, "approved"), "only the step actor");
    await refused(decide(first!.id, u.admin.id, "cancelled"), "only the step actor");
    await decide(first!.id, u.admin.id, "rejected");
  });

  it("결정 기록: 승인 단계에 sent_back 을 넣으면 거부", async () => {
    const e = await approved();
    const steps = await stepsOf(e.id);
    const payStep = steps.find((s) => s.isPay)!;
    await refused(decide(steps[0]!.id, steps[0]!.actorId, "sent_back"), "only the pay step");
    await refused(decide(payStep.id, u.other.id, "sent_back"), "only the step actor");
    await decide(payStep.id, u.admin.id, "sent_back");
  });

  it("reassign 이 아닌 기록에 from/to 가 있으면 거부", async () => {
    const e = await submitted();
    const [first] = await stepsOf(e.id);
    for (const more of [
      { fromActorId: u.lead.id },
      { toActorId: u.lead.id },
      { fromActorId: u.lead.id, toActorId: u.other.id },
    ]) {
      await expect(decide(first!.id, first!.actorId, "approved", more)).rejects.toMatchObject({
        cause: { constraint_name: "approval_events_reassign_pair" },
      });
    }
  });

  it("payments: 금액·지급자 칸 UPDATE 는 거부, 취소 세 칸은 한 번만", async () => {
    const e = await approved();
    await pay(e.id);
    const set = (patch: Partial<typeof payments.$inferInsert>) =>
      t.db.update(payments).set(patch).where(eq(payments.expenseId, e.id));
    const cancel = { cancelledAt: clock.now(), cancelledBy: u.admin.id, cancelReason: "x" };
    await refused(set({ payable: 2 }), "only allow cancelling once");
    await refused(set({ paidBy: u.admin.id }), "only allow cancelling once");
    await refused(set({ ...cancel, payDate: TOMORROW }), "only allow cancelling once");
    await set(cancel);
    await refused(set({ cancelReason: "y" }), "only allow cancelling once");
  });

  it("payments 줄은 지울 수 없다", async () => {
    const e = await approved();
    await pay(e.id);
    await refused(t.db.delete(payments), "append-only");
  });

  it("취소한 승인만 있는 회차는 지급할 수 없다", async () => {
    const e = await submitted();
    const [first] = await stepsOf(e.id);
    await decide(first!.id, first!.actorId, "approved");
    await decide(first!.id, first!.actorId, "cancelled");
    await refused(pay(e.id), "paid_by cannot pay");
  });

  /** 두 승인 단계 중 앞 단계만 끝났는데 상태 칸만 approved 인 건. */
  async function halfApproved() {
    const e = await submitted();
    await e.run(u.lead, "approve");
    await t.db.update(expenses).set({ status: "approved", currentSeq: 3 });
    return e;
  }

  it("승인 단계가 하나라도 남으면 지급할 수 없다", async () => {
    const e = await submitted();
    await e.run(u.lead, "approve");
    await refused(pay(e.id), "paid_by cannot pay");
    await t.db.update(expenses).set({ status: "approved", currentSeq: 3 });
    await refused(pay(e.id), "paid_by cannot pay");
  });

  it("앱의 지급 대상·버튼·지급도 같은 정의를 본다", async () => {
    const e = await halfApproved();
    const queue = await t.db.transaction((tx) => payQueue(tx, u.officer));
    expect(queue.items).toEqual([]);
    const detail = await t.db.transaction((tx) => getExpense(tx, u.officer, e.id));
    expect(detail.actions).not.toContain("pay");
    await expect(
      t.db.transaction((tx) =>
        transition(tx, e.id, "pay", u.officer, clock, { version: e.version, payDate: TODAY }),
      ),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await t.db.select().from(payments)).toEqual([]);
  });

  it("돌려보낸 건은 지급할 수 없다", async () => {
    const e = await approved();
    await e.run(u.officer, "send_back", { reason: "계좌" });
    await refused(pay(e.id), "paid_by cannot pay");
  });

  it("지난 회차로는 지급할 수 없다", async () => {
    const e = await approved();
    await e.run(u.officer, "send_back", { reason: "계좌" });
    await e.run(u.member, "submit");
    await approveAll(t.db, e);
    await refused(pay(e.id), "paid_by cannot pay");
    await pay(e.id, { round: 2 });
  });

  it("새 지급 줄은 취소 칸을 채워 넣을 수 없다", async () => {
    const e = await approved();
    const cancel = { cancelledAt: clock.now(), cancelledBy: u.other.id, cancelReason: "x" };
    for (const more of [cancel, { cancelReason: "x" }]) {
      await refused(pay(e.id, more), "a new payment starts uncancelled");
    }
  });
});

describe("지급 확정일", () => {
  const paid = (expenseId: number) =>
    t.db.select().from(payments).where(eq(payments.expenseId, expenseId));

  it("내일 지급일은 거부", async () => {
    const e = await approved();
    await expect(e.run(u.officer, "pay", { payDate: TOMORROW })).rejects.toMatchObject({
      code: "INVALID_INPUT",
      field: "payDate",
    });
    expect(await paid(e.id)).toEqual([]);
  });

  it("부가세 증빙일이 미래면 오늘 지급해도 거부", async () => {
    const e = await approved({ ...sample, taxKindId: KIND.vat, evidenceDate: TOMORROW });
    await expect(e.run(u.officer, "pay")).rejects.toMatchObject({ code: "TAX_DATE_IN_FUTURE" });
    expect(await paid(e.id)).toEqual([]);
  });

  it("증빙일이 오늘이면 지급", async () => {
    const e = await approved({ ...sample, taxKindId: KIND.vat, evidenceDate: TODAY });
    await e.run(u.officer, "pay");
    expect(await paid(e.id)).toHaveLength(1);
  });

  it("세율 기준일이 아닌 증빙일은 미래여도 지급", async () => {
    const e = await approved({ ...sample, evidenceDate: TOMORROW });
    await e.run(u.officer, "pay");
    expect(await paid(e.id)).toHaveLength(1);
  });
});

it("일반 지급 단계는 원래 출처를 잃어도 pay 가 있으면 지급한다(설정 §5-5)", async () => {
  const e = await approved();
  await unassign(t.db, u.officer.id, u.ids.role("경영관리"));
  await t.db.insert(userRoles).values({ userId: u.officer.id, roleId: u.ids.role("관리자") });
  await e.run(await loadActor(t.db, u.officer.id), "pay");
});

describe("DB 가 앱과 같은 규칙을 지킨다", () => {
  const insert = (
    stepId: number,
    actorId: number,
    kind: (typeof approvalEvents.$inferInsert)["kind"],
    more: Partial<typeof approvalEvents.$inferInsert> = {},
  ) => t.db.insert(approvalEvents).values({ stepId, actorId, kind, at: clock.now(), ...more });
  const refused = (query: PromiseLike<unknown>, message: string) =>
    expect(query).rejects.toMatchObject({ cause: { message: expect.stringContaining(message) } });
  const stored = async (id: number) =>
    (await t.db.select().from(expenses).where(eq(expenses.id, id)))[0]!;

  it("다음 단계가 승인했다가 취소했으면 앞 단계 승인은 직접 넣어도 취소 못 한다", async () => {
    const e = await submitted();
    const [first, second] = await stepsOf(e.id);
    await insert(first!.id, u.lead.id, "approved");
    await insert(second!.id, u.officer.id, "approved");
    await insert(second!.id, u.officer.id, "cancelled");
    await refused(insert(first!.id, u.lead.id, "cancelled"), "only the step actor");
  });

  it("비활성인 사람은 자기 승인을 취소 못 한다", async () => {
    const e = await submitted();
    const [first] = await stepsOf(e.id);
    await insert(first!.id, u.lead.id, "approved");
    await deactivate(t.db, u.lead.id);
    await refused(insert(first!.id, u.lead.id, "cancelled"), "only the step actor");
  });

  it("비활성인 사람은 어떤 결정·취소·넘기기도 못 한다", async () => {
    const e = await approved();
    const steps = await stepsOf(e.id);
    const payStep = steps.find((s) => s.isPay)!;
    const open = await submitted();
    const [first] = await stepsOf(open.id);
    for (const actor of [u.lead, u.officer, u.admin]) await deactivate(t.db, actor.id);
    await refused(insert(first!.id, u.lead.id, "approved"), "only the step actor");
    await refused(insert(first!.id, u.admin.id, "rejected", { comment: "x" }), "only the step actor");
    await refused(insert(payStep.id, u.admin.id, "sent_back", { comment: "x" }), "only the step actor");
    await refused(
      insert(first!.id, u.admin.id, "reassign", { fromActorId: u.lead.id, toActorId: u.other.id }),
      "reassign needs expense.manage",
    );
    const [row] = await t.sql`select
      may_cancel_payment(${e.id}, ${u.officer.id}, ${u.officer.id}) as own,
      may_cancel_payment(${e.id}, ${u.officer.id}, ${u.admin.id}) as managed,
      may_pay(${e.id}, 1, ${u.officer.id}) as pay`;
    expect(row).toEqual({ own: false, managed: false, pay: false });
  });

  it.each([null, "", "  ", "\n\t"])("사유가 %j 이면 반려·돌려보내기·지급 취소를 거부", async (text) => {
    const open = await submitted();
    const [first] = await stepsOf(open.id);
    const e = await approved();
    const payStep = (await stepsOf(e.id)).find((s) => s.isPay)!;
    const check = (query: PromiseLike<unknown>, name: string) =>
      expect(query).rejects.toMatchObject({ cause: { constraint_name: name } });
    const more = { comment: text };
    await check(insert(first!.id, u.lead.id, "rejected", more), "approval_events_reason");
    await check(insert(payStep.id, u.officer.id, "sent_back", more), "approval_events_reason");
    expect((await stored(open.id)).status).toBe("submitted");
    expect((await stored(e.id)).status).toBe("approved");
    if (text === null) return;
    await e.run(u.officer, "pay");
    await check(
      t.db.update(payments).set({ cancelledAt: clock.now(), cancelledBy: u.officer.id, cancelReason: text }),
      "payments_cancel_reason",
    );
  });

  it("상태를 바꾸는 기록은 version 을 올려, 낡은 화면의 요청은 CONFLICT", async () => {
    // 같은 사람이 연속 두 승인 단계를 맡는다.
    await t.db.insert(userRoles).values({ userId: u.lead.id, roleId: u.ids.role("경영관리") });
    const e = await submitted();
    const [first] = await stepsOf(e.id);
    await insert(first!.id, u.lead.id, "approved");
    expect((await stored(e.id)).version).toBe(e.version + 1);
    await expect(e.run(u.officer, "approve")).rejects.toMatchObject({ code: "CONFLICT" });
  });

  it("기록 하나에 version 은 정확히 1 오른다(직접 넣기)", async () => {
    const e = await submitted();
    const steps = await stepsOf(e.id);
    const [first] = steps;
    const payStep = steps.find((s) => s.isPay)!;
    let version = e.version;
    const bumped = async (query: PromiseLike<unknown>) => {
      await query;
      expect((await stored(e.id)).version).toBe(++version);
    };
    await bumped(
      insert(first!.id, u.admin.id, "reassign", { fromActorId: u.lead.id, toActorId: u.officer.id }),
    );
    await bumped(insert(first!.id, u.officer.id, "approved"));
    await bumped(insert(first!.id, u.officer.id, "cancelled"));
    await bumped(insert(first!.id, u.officer.id, "approved"));
    await bumped(insert(steps[1]!.id, u.officer.id, "approved"));
    await bumped(insert(payStep.id, u.officer.id, "sent_back", { comment: "x" }));
  });

  it("앱을 거친 결정도 version 은 정확히 1 오른다", async () => {
    const e = await submitted();
    const check = async () => expect((await stored(e.id)).version).toBe(e.version);
    await e.run(u.admin, "reassign", { toUserId: u.officer.id });
    await check();
    await e.run(u.officer, "approve");
    await check();
    await e.run(u.officer, "cancel_approval");
    await check();
    await e.run(u.officer, "reject", { comment: "x" });
    await check();
  });
});

/** 잠금을 기다리는 곳이 생기거나 그 일이 끝날 때까지. */
async function blockedOrSettled(work: Promise<unknown>) {
  let settled = false;
  void work.then(
    () => (settled = true),
    () => (settled = true),
  );
  for (let i = 0; i < 500 && !settled; i++) {
    const [row] = await t.sql`select count(*)::int as n from pg_locks
      where locktype = 'advisory' and not granted`;
    if (row!.n > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

it("먼저 커밋되는 스위치 끄기가 본인 처리를 막는다", async () => {
  await t.clear();
  const ids = await buildCompany(t.db, "c4");
  await setSelfHandling(t.db, true);
  const z = await loadActor(t.db, ids.user("Z"));
  const e = await draft(t.db, z, clock);
  await e.run(z, "submit");
  const [row] = await t.db
    .select()
    .from(settings)
    .where(eq(settings.key, "self_handling"));

  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let written!: () => void;
  const wrote = new Promise<void>((resolve) => (written = resolve));
  const admin = t.db.transaction(async (tx) => {
    const change = {
      kind: "company",
      key: "self_handling",
      version: row!.version,
      value: { enabled: false },
    } as const;
    await runAdminChange(tx, z.id, change, clock);
    written();
    await gate;
  });
  await wrote;
  const approve = t.db.transaction((tx) =>
    transition(tx, e.id, "approve", z, clock, { version: e.version }),
  );
  await blockedOrSettled(approve);
  release();
  await admin;
  await expect(approve).rejects.toMatchObject({ code: "STEP_NOT_QUALIFIED" });
  expect(await t.db.select().from(approvalEvents)).toEqual([]);
});
