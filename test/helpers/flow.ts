import { and, asc, eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { approvalSteps, expenses } from "../../db/schema";
import { loadActor } from "../../src/flow/access";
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
      const done = await db.transaction((tx) =>
        // 지급일을 따로 안 주면 화면 기본값처럼 오늘(KST).
        transition(tx, id, action, actor, clock, {
          payDate: todayKst(clock),
          ...input,
          version,
        }),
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
