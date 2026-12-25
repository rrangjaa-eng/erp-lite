/** 작성자는 관리 권한으로 자기 건을 풀지 못한다. 앱과 DB 가 같은 정의로 막는다. */
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approvalEvents, approvalSteps, payments, userRoles } from "../../db/schema";
import { loadActor } from "../../src/flow/access";
import { blockedList } from "../../src/flow/blocked";
import { deactivate, dropCapability, insertSubmitted, setSelfHandling } from "../helpers/admin";
import { buildCompany } from "../helpers/build-company";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { approveAll, draft } from "../helpers/flow";

const clock = fixedClock("2026-12-24T03:00:00Z");

let t: Awaited<ReturnType<typeof openTestDb>>;
let u: Awaited<ReturnType<typeof t.reset>>;

beforeAll(async () => {
  t = await openTestDb();
});
afterAll(() => t.sql.end());
beforeEach(async () => {
  u = await t.reset();
});

/** 관리자(expense.manage)가 낸 건. 승인·지급 담당은 경영관리다. */
async function own() {
  const e = await draft(t.db, u.admin, clock);
  await e.run(u.admin, "submit");
  return e;
}
const stepsOf = (expenseId: number) =>
  t.db
    .select()
    .from(approvalSteps)
    .where(eq(approvalSteps.expenseId, expenseId))
    .orderBy(asc(approvalSteps.seq));
const holders = async (expenseId: number) => (await stepsOf(expenseId)).map((s) => s.actorId);
const eventKinds = async () =>
  (await t.db.select().from(approvalEvents).orderBy(asc(approvalEvents.id))).map((x) => x.kind);
const refused = (query: PromiseLike<unknown>, message: string) =>
  expect(query).rejects.toMatchObject({ cause: { message: expect.stringContaining(message) } });
type Event = typeof approvalEvents.$inferInsert;
const record = (
  stepId: number,
  actorId: number,
  kind: Event["kind"],
  more: Partial<Event> = {},
) => t.db.insert(approvalEvents).values({ stepId, actorId, kind, at: clock.now(), ...more });

describe("본인 처리 승인 담당자는 자기 건을 반려하지 못한다", () => {
  it("앱과 DB 모두 거부, 승인 전이라 회수는 된다", async () => {
    await t.clear();
    const ids = await buildCompany(t.db, "c4");
    await setSelfHandling(t.db, true);
    const z = await loadActor(t.db, ids.user("Z"));
    const e = await draft(t.db, z, clock);
    await e.run(z, "submit");
    await expect(e.run(z, "reject", { comment: "x" })).rejects.toMatchObject({ code: "FORBIDDEN" });
    const [first] = await stepsOf(e.id);
    await refused(record(first!.id, z.id, "rejected"), "only the step actor");
    await e.run(z, "withdraw");
  });
});

describe("DB: 작성자인 관리자", () => {
  it("자기 건에 rejected·sent_back 기록을 넣지 못한다", async () => {
    const e = await own();
    const [first, , pay] = await stepsOf(e.id).then((s) => [s[0], null, s.at(-1)] as const);
    await refused(record(first!.id, u.admin.id, "rejected"), "only the step actor");
    await approveAll(t.db, e);
    await refused(record(pay!.id, u.admin.id, "sent_back"), "only the step actor");
  });

  it("자기 건의 담당자를 바꾸지 못한다", async () => {
    await t.db.insert(userRoles).values({ userId: u.other.id, roleId: u.ids.role("관리자") });
    const e = await own();
    const [first] = await stepsOf(e.id);
    const before = await holders(e.id);
    await refused(
      record(first!.id, u.admin.id, "reassign", {
        fromActorId: u.officer.id,
        toActorId: u.other.id,
      }),
      "needs expense.manage",
    );
    expect(await holders(e.id)).toEqual(before);
  });

  it("자기 건의 지급을 직접 취소하지 못한다", async () => {
    const e = await own();
    await approveAll(t.db, e);
    await e.run(u.officer, "pay");
    await refused(
      t.db
        .update(payments)
        .set({ cancelledAt: clock.now(), cancelledBy: u.admin.id, cancelReason: "x" }),
      "cannot cancel",
    );
  });
});

it("DB: 기록이 안 들어가면 담당자도 안 바뀐다", async () => {
  const e = await draft(t.db, u.member, clock);
  await e.run(u.member, "submit");
  await e.run(u.lead, "approve");
  const [used] = await t.db.select().from(approvalEvents);
  const [, second] = await stepsOf(e.id);
  const before = await holders(e.id);
  await t.db
    .insert(approvalEvents)
    .overridingSystemValue()
    .values({
      id: used!.id,
      stepId: second!.id,
      kind: "reassign",
      actorId: u.admin.id,
      fromActorId: u.officer.id,
      toActorId: u.admin.id,
      at: clock.now(),
    })
    .onConflictDoNothing();
  expect(await holders(e.id)).toEqual(before);
  expect(await eventKinds()).toEqual(["approved"]);
});

it("DB: 지급했다 취소한 회차의 승인은 취소하지 못한다", async () => {
  const e = await draft(t.db, u.member, clock);
  await e.run(u.member, "submit");
  await approveAll(t.db, e);
  await e.run(u.officer, "pay");
  await e.run(u.officer, "cancel_payment", { reason: "x" });
  const [, last] = await stepsOf(e.id);
  await refused(record(last!.id, u.officer.id, "cancelled"), "only the step actor");
});

it("DB: 다음 단계가 승인한 뒤에는 앞 승인을 취소하지 못한다", async () => {
  const e = await draft(t.db, u.member, clock);
  await e.run(u.member, "submit");
  await approveAll(t.db, e);
  const [first] = await stepsOf(e.id);
  await refused(record(first!.id, u.lead.id, "cancelled"), "only the step actor");
});

it("DB: 자격을 잃은 담당자의 승인 기록은 거부", async () => {
  const e = await draft(t.db, u.member, clock);
  await e.run(u.member, "submit");
  const [first] = await stepsOf(e.id);
  await deactivate(t.db, u.lead.id);
  await refused(record(first!.id, u.lead.id, "approved"), "only the step actor");
});

it("DB: 맡을 다른 지급자가 있으면 작성자의 본인 지급은 거부", async () => {
  await setSelfHandling(t.db, true);
  const { expenseId, stepIds } = await insertSubmitted(t.db, {
    authorId: u.officer.id,
    teamId: 2,
    steps: [
      { actorId: u.admin.id, source: "backup" },
      { actorId: u.officer.id, source: "self", isPay: true },
    ],
    at: clock.now(),
    selfHandling: true,
    status: "approved",
  });
  await record(stepIds[0]!, u.admin.id, "approved");
  await refused(record(stepIds[1]!, u.officer.id, "sent_back"), "only the step actor");
  await refused(
    t.db.insert(payments).values({
      expenseId,
      round: 1,
      vat: 0,
      withholding: 0,
      companyBorne: 0,
      payable: 1,
      taxInputs: {},
      formula: "-",
      payDate: "2026-12-24",
      paidAt: clock.now(),
      paidBy: u.officer.id,
    }),
    "paid_by cannot pay",
  );
});

it("본인 지급 담당자가 돌려보낸 것만으로도 「본인 처리」 목록에 남는다", async () => {
  await setSelfHandling(t.db, true);
  await dropCapability(t.db, u.ids.role("관리자"), "pay");
  const e = await draft(t.db, u.officer, clock);
  await e.run(u.officer, "submit");
  await approveAll(t.db, e);
  await e.run(u.officer, "send_back", { reason: "계좌" });
  const list = await t.db.transaction((tx) => blockedList(tx, clock));
  expect(list.f.recentSelf).toMatchObject([{ expenseId: e.id }]);
});
