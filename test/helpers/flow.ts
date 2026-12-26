import { and, asc, eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { approvalSteps, expenseRounds, expenses } from "../../db/schema";
import { loadActor } from "../../src/flow/access";
import { expectedOf, taxFor } from "../../src/flow/amounts";
import { currentRound } from "../../src/flow/rounds";
import type { expenseInput } from "../../src/flow/input";
import type { Action } from "../../src/flow/machine";
import type { Actor } from "../../src/flow/permissions";
import { createExpense, transition, type TransitionInput } from "../../src/flow/transition";
import { won } from "../../src/money";
import { todayKst, type Clock } from "../../src/time";
import type { z } from "zod";

/** 처음 틀의 세금 종류 순서(시험 회사는 모두 이 순서로 넣는다). */
export const KIND = { none: 1, vat: 2, business: 3, other: 4, borne: 5 } as const;

export type ExpenseData = z.output<typeof expenseInput>;

export const sample: ExpenseData = {
  title: "강의료",
  payeeName: "홍길동",
  payeeBank: "국민은행",
  payeeAccountNo: "12345678904821",
  payeeAccountHolder: "홍길동",
  supplyKrw: won(1_000_000),
  taxKindId: 3,
  categoryId: 1,
  recipientCount: 1,
  evidenceDate: "2026-12-01",
};

/** 지급 화면이 그 지급일로 보여 줄 값. 낸 적 없으면 없다. */
export async function expectedFor(db: Db, expenseId: number, payDate: string) {
  return db.transaction(async (tx) => {
    const [round] = await tx
      .select({ round: expenseRounds })
      .from(expenses)
      .innerJoin(expenseRounds, currentRound)
      .where(eq(expenses.id, expenseId));
    if (!round) return undefined;
    const { tax, inputs } = await taxFor(tx, round.round, payDate);
    return expectedOf(round.round.round, payDate, inputs, tax);
  });
}

/** 지출결의 하나를 만들고, 직전 결과의 version 으로 행동을 이어 간다. */
export async function draft(db: Db, author: Actor, clock: Clock, data: ExpenseData = sample) {
  const made = await db.transaction((tx) => createExpense(tx, author, clock, data));
  const { id } = made;
  let { version } = made;
  return {
    id,
    get version() {
      return version;
    },
    async run(actor: Actor, action: Action, input: Omit<TransitionInput, "version"> = {}) {
      // 지급일을 따로 안 주면 화면 기본값처럼 오늘(KST), 예상값은 그 날짜로 방금 본 값.
      const given = { payDate: todayKst(clock), ...input };
      const expected =
        action === "pay" && given.payDate ? await expectedFor(db, id, given.payDate) : undefined;
      const done = await db.transaction((tx) =>
        transition(tx, id, action, actor, clock, { expected, ...given, version }),
      );
      version = done.version;
    },
  };
}

type Draft = Awaited<ReturnType<typeof draft>>;

/** 이번 회차 결재 줄에 박힌 사람들이 차례로 승인한다. */
export async function approveAll(db: Db, e: Draft) {
  const steps = await db
    .select({ actorId: approvalSteps.actorId })
    .from(approvalSteps)
    .innerJoin(expenses, eq(expenses.id, approvalSteps.expenseId))
    .where(
      and(
        eq(expenses.id, e.id),
        eq(approvalSteps.round, expenses.round),
        eq(approvalSteps.isPay, false),
      ),
    )
    .orderBy(asc(approvalSteps.seq));
  for (const step of steps) await e.run(await loadActor(db, step.actorId), "approve");
}
