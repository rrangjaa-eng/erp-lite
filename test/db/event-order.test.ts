/**
 * 결재 기록·지급의 확인은 앞서 쓰인 것의 효과를 모두 본 뒤에 한다.
 * 한 문장에 여러 줄을 넣거나 두 접속이 동시에 써도 같다.
 */
import { asc, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  approvalEvents,
  approvalSteps,
  payments,
  userRoles,
} from "../../db/schema";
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

/** 첫 단계 담당은 lead(B). other(C)는 넘겨받을 수 있고 admin(M)은 작성자 아닌 관리자다. */
async function submitted() {
  await t.db
    .insert(userRoles)
    .values({ userId: u.other.id, roleId: u.ids.role("관리자") });
  const e = await draft(t.db, u.member, clock);
  await e.run(u.member, "submit");
  return e;
}
const stepsOf = (expenseId: number) =>
  t.db
    .select()
    .from(approvalSteps)
    .where(eq(approvalSteps.expenseId, expenseId))
    .orderBy(asc(approvalSteps.seq));
const holders = async (expenseId: number) =>
  (await stepsOf(expenseId)).map((s) => s.actorId);
const eventKinds = async () =>
  (
    await t.db.select().from(approvalEvents).orderBy(asc(approvalEvents.id))
  ).map((x) => x.kind);
const refused = (query: PromiseLike<unknown>, message: string) =>
  expect(query).rejects.toMatchObject({
    cause: { message: expect.stringContaining(message) },
  });

const reassign = (stepId: number, fromActorId: number) => ({
  stepId,
  kind: "reassign" as const,
  actorId: u.admin.id,
  fromActorId,
  toActorId: u.other.id,
  at: clock.now(),
});
const decision = (
  stepId: number,
  actorId: number,
  kind: "approved" | "cancelled",
) => ({
  stepId,
  kind,
  actorId,
  at: clock.now(),
});
const paymentBy = (expenseId: number, paidBy: number) => ({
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
  paidBy,
});

describe("한 문장 여러 줄", () => {
  it("넘긴 뒤 옛 담당자의 승인은 거부하고 아무것도 남기지 않는다", async () => {
    const e = await submitted();
    const [first] = await stepsOf(e.id);
    const before = await holders(e.id);
    await refused(
      t.db
        .insert(approvalEvents)
        .values([
          reassign(first!.id, u.lead.id),
          decision(first!.id, u.lead.id, "approved"),
        ]),
      "only the step actor",
    );
    expect(await eventKinds()).toEqual([]);
    expect(await holders(e.id)).toEqual(before);
  });

  it("승인한 뒤 같은 단계를 넘기는 것도 거부한다", async () => {
    const e = await submitted();
    const [first] = await stepsOf(e.id);
    const before = await holders(e.id);
    await refused(
      t.db
        .insert(approvalEvents)
        .values([
          decision(first!.id, u.lead.id, "approved"),
          reassign(first!.id, u.lead.id),
        ]),
      "already approved",
    );
    expect(await eventKinds()).toEqual([]);
    expect(await holders(e.id)).toEqual(before);
  });

  it("지급 담당을 넘긴 문장에서 옛 담당자의 지급은 거부한다", async () => {
    const e = await submitted();
    await approveAll(t.db, e);
    const pay = (await stepsOf(e.id)).at(-1)!;
    await expect(
      t.sql`with r as (
          insert into approval_events (step_id, kind, actor_id, from_actor_id, to_actor_id, at)
          values (${pay.id}, 'reassign', ${u.admin.id}, ${u.officer.id}, ${u.admin.id}, now())
          returning id)
        insert into payments (expense_id, round, vat, withholding, company_borne, payable,
          tax_inputs, formula, pay_date, paid_at, paid_by)
        select ${e.id}, 1, 0, 0, 0, 1, '{}', '-', '2026-12-24', now(), ${u.officer.id} from r`,
    ).rejects.toMatchObject({
      message: expect.stringContaining("paid_by cannot pay"),
    });
    expect(await t.db.select().from(payments)).toEqual([]);
  });
});

/** 행 잠금을 기다리는 곳이 생기거나 그 일이 끝날 때까지. */
async function blockedOrSettled(work: Promise<unknown>) {
  let settled = false;
  void work.then(
    () => (settled = true),
    () => (settled = true),
  );
  for (let i = 0; i < 500 && !settled; i++) {
    const [row] =
      await t.sql`select count(*)::int as n from pg_locks where not granted`;
    if (row!.n > 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

type Writer = Pick<typeof t.db, "insert">;

/** first 를 커밋하지 않은 채 second 를 넣어 보고, first 를 커밋한다. */
async function race(
  first: (db: Writer) => PromiseLike<unknown>,
  second: (db: Writer) => PromiseLike<unknown>,
  message: string,
) {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  let written!: () => void;
  const wrote = new Promise<void>((resolve) => (written = resolve));
  const winner = t.db.transaction(async (tx) => {
    await first(tx);
    written();
    await gate;
  });
  await wrote;
  const loser = Promise.resolve(second(other.db));
  const lost = refused(loser, message);
  await blockedOrSettled(loser);
  release();
  await winner;
  await lost;
}

describe("두 접속이 직접 동시에 써도 뒤의 것은 앞의 것을 본다", () => {
  const events = (row: typeof approvalEvents.$inferInsert) => (db: Writer) =>
    db.insert(approvalEvents).values(row);

  it("넘기기가 먼저면 옛 담당자의 승인은 거부", async () => {
    const e = await submitted();
    const [first] = await stepsOf(e.id);
    await race(
      events(reassign(first!.id, u.lead.id)),
      events(decision(first!.id, u.lead.id, "approved")),
      "only the step actor",
    );
    expect(await eventKinds()).toEqual(["reassign"]);
  });

  it("승인이 먼저면 넘기기는 거부", async () => {
    const e = await submitted();
    const [first] = await stepsOf(e.id);
    await race(
      events(decision(first!.id, u.lead.id, "approved")),
      events(reassign(first!.id, u.lead.id)),
      "already approved",
    );
    expect((await holders(e.id))[0]).toBe(u.lead.id);
  });

  /** 승인이 모두 끝난 상태. last 는 마지막 승인 단계다. */
  async function allApproved() {
    const e = await submitted();
    await approveAll(t.db, e);
    const last = (await stepsOf(e.id)).filter((s) => !s.isPay).at(-1)!;
    return { e, last };
  }
  const pay = (expenseId: number) => (db: Writer) =>
    db.insert(payments).values(paymentBy(expenseId, u.officer.id));

  it("승인 취소가 먼저면 지급은 거부", async () => {
    const { e, last } = await allApproved();
    await race(
      events(decision(last.id, last.actorId, "cancelled")),
      pay(e.id),
      "paid_by cannot pay",
    );
  });

  it("지급이 먼저면 승인 취소는 거부", async () => {
    const { e, last } = await allApproved();
    await race(
      pay(e.id),
      events(decision(last.id, last.actorId, "cancelled")),
      "only the step actor",
    );
  });
});

/** 지금 담당은 other(C). lead(B)·other(C) 모두 맡을 수 있고 admin(M)이 넘긴다. */
async function heldByOther() {
  const e = await submitted();
  const [first] = await stepsOf(e.id);
  await t.db.insert(approvalEvents).values(reassign(first!.id, u.lead.id));
  return { e, step: first! };
}

/** t 가 지출결의 줄을 잡은 채 other 의 일을 시작시키고, t 의 일을 커밋한 뒤 other 의 결과를 돌려준다. */
async function behindLock(
  expenseId: number,
  waiting: () => Promise<unknown>,
  holder: (tx: Writer) => PromiseLike<unknown>,
) {
  let settle!: (r: PromiseSettledResult<unknown>) => void;
  const result = new Promise<PromiseSettledResult<unknown>>(
    (resolve) => (settle = resolve),
  );
  await t.db.transaction(async (tx) => {
    await tx.execute(
      sql`select id from expenses where id = ${expenseId} for update`,
    );
    const work = waiting();
    void work.then(
      (value) => settle({ status: "fulfilled", value }),
      (reason: unknown) => settle({ status: "rejected", reason }),
    );
    await blockedOrSettled(work);
    await holder(tx);
  });
  return result;
}

describe("담당자는 단계의 칸 하나이고 넘기기 기록과 같은 순간에 바뀐다", () => {
  it("r3: 기다리던 다중 문장에서 넘긴 뒤 옛 담당자의 승인은 거부", async () => {
    const { e, step } = await heldByOther();
    // other 접속의 문장은 첫 줄의 기록 번호를 받은 뒤 잠금을 기다린다.
    const outcome = await behindLock(
      e.id,
      () =>
        Promise.resolve(
          other.db
            .insert(approvalEvents)
            .values([
              { ...reassign(step.id, u.lead.id), toActorId: u.other.id },
              decision(step.id, u.lead.id, "approved"),
            ]),
        ),
      (tx) =>
        tx
          .insert(approvalEvents)
          .values({ ...reassign(step.id, u.other.id), toActorId: u.lead.id }),
    );
    expect(outcome).toMatchObject({
      status: "rejected",
      reason: {
        cause: { message: expect.stringContaining("only the step actor") },
      },
    });
    expect(await eventKinds()).toEqual(["reassign", "reassign"]);
    expect((await holders(e.id))[0]).toBe(u.lead.id);
  });

  it("승인 취소가 기다리는 동안 취소·재승인이 끝나도 단계 상태는 마지막에 커밋된 쪽이다", async () => {
    const e = await submitted();
    await approveAll(t.db, e);
    const last = (await stepsOf(e.id)).filter((s) => !s.isPay).at(-1)!;
    const outcome = await behindLock(
      e.id,
      () =>
        Promise.resolve(
          other.db
            .insert(approvalEvents)
            .values(decision(last.id, last.actorId, "cancelled")),
        ),
      async (tx) => {
        await tx
          .insert(approvalEvents)
          .values(decision(last.id, last.actorId, "cancelled"));
        await tx
          .insert(approvalEvents)
          .values(decision(last.id, last.actorId, "approved"));
      },
    );
    expect(outcome.status).toBe("fulfilled");
    const [row] =
      await t.sql`select approval_step_completed(${last.id}::int) as done`;
    expect(row!.done).toBe(false);
  });

  it("기록 번호는 DB 가 낸다: 쓴 적 있는 번호·새 번호 모두 직접 주면 거부", async () => {
    const { e, step } = await heldByOther();
    const [used] = await t.db.select().from(approvalEvents);
    const before = await holders(e.id);
    const explicit = (id: number) =>
      t.db
        .insert(approvalEvents)
        .overridingSystemValue()
        .values({ id, ...reassign(step.id, u.other.id), toActorId: u.lead.id })
        .onConflictDoNothing();
    await refused(explicit(used!.id), "issued by the database");
    await refused(explicit(9999), "issued by the database");
    expect(await holders(e.id)).toEqual(before);
    expect(await eventKinds()).toEqual(["reassign"]);
  });
});

describe("지급은 승인 단계가 하나 이상이고 모두 끝난 회차에만", () => {
  /** 승인 상태로 만든 2회차. 결재 줄은 비어 있다. */
  async function bareRound(tx: Writer & Pick<typeof t.db, "execute">) {
    const e = await submitted();
    await tx.execute(sql`insert into expense_rounds
      select (jsonb_populate_record(r, jsonb_build_object('round', 2))).* from expense_rounds r
      where r.expense_id = ${e.id} and r.round = 1`);
    await tx.execute(sql`update expenses set round = 2, status = 'approved', current_seq = 2
      where id = ${e.id}`);
    const step = (seq: number, isPay: boolean, actorId: number) => ({
      expenseId: e.id,
      round: 2,
      seq,
      isPay,
      sourceKind: isPay ? ("pay_fallback" as const) : ("person" as const),
      sourceUserId: isPay ? null : actorId,
      actorId,
    });
    return { e, step };
  }

  it("승인 단계가 없는 회차의 지급은 거부", async () => {
    await expect(
      t.db.transaction(async (tx) => {
        const { e, step } = await bareRound(tx);
        await tx.insert(approvalSteps).values(step(2, true, u.officer.id));
        await tx
          .insert(payments)
          .values({ ...paymentBy(e.id, u.officer.id), round: 2 });
        await tx.insert(approvalSteps).values(step(1, false, u.lead.id));
      }),
    ).rejects.toMatchObject({
      cause: { message: expect.stringContaining("paid_by cannot pay") },
    });
    expect(await t.db.select().from(payments)).toEqual([]);
  });

  it("기록·지급이 생긴 회차에는 결재 단계를 더하지 못한다", async () => {
    const e = await submitted();
    await approveAll(t.db, e);
    await t.db.insert(payments).values(paymentBy(e.id, u.officer.id));
    await refused(
      t.db.insert(approvalSteps).values({
        expenseId: e.id,
        round: 1,
        seq: 9,
        isPay: false,
        sourceKind: "person",
        sourceUserId: u.lead.id,
        actorId: u.lead.id,
      }),
      "round has started",
    );
  });
});
