import type { z } from "zod";
import { getDb, type Tx } from "../../db/client";
import { systemClock, type Clock } from "../time";
import { AppError, type ErrorCode } from "./errors";
import * as input from "./input";
import type { Action } from "./machine";
import type { Actor } from "./permissions";
import { currentActor, setDevUser } from "./session";
import { createExpense, transition, type TransitionInput } from "./transition";

export type Result<T> = { ok: true; data: T } | { ok: false; code: ErrorCode; field?: string };

async function result<T>(run: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await run() };
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    const { code, field } = error;
    return { ok: false, code, ...(field && { field }) };
  }
}

/** 서버 행동 하나 = 트랜잭션 하나: 입력 파싱 → 로그인 사용자 → fn. */
function action<S extends z.ZodType, T>(
  schema: S,
  fn: (tx: Tx, actor: Actor, clock: Clock, data: z.output<S>) => Promise<T>,
) {
  return (raw: unknown) =>
    result(async () => {
      const data = input.parseInput(schema, raw);
      const db = getDb();
      const actor = await currentActor(db);
      return db.transaction((tx) => fn(tx, actor, systemClock, data));
    });
}

function step<S extends z.ZodType<{ expenseId: number; version: number }>>(
  name: Action,
  schema: S,
  extra: (data: z.output<S>) => Omit<TransitionInput, "version"> = () => ({}),
) {
  return action(schema, (tx, actor, clock, data) =>
    transition(tx, data.expenseId, name, actor, clock, { ...extra(data), version: data.version }),
  );
}

export const createExpenseAction = action(input.expenseInput, createExpense);
export const editAction = step("edit", input.editInput, (data) => ({
  data: input.expenseInput.parse(data), // expenseId·version 을 떼어 낸다
}));
export const deleteAction = step("delete", input.refInput);
export const submitAction = step("submit", input.refInput);
export const withdrawAction = step("withdraw", input.refInput);
export const approveAction = step("approve", input.refInput);
export const rejectAction = step("reject", input.rejectInput, ({ comment }) => ({ comment }));
export const cancelApprovalAction = step("cancel_approval", input.refInput);
export const payAction = step("pay", input.refInput);
export const cancelPaymentAction = step("cancel_payment", input.cancelPaymentInput, ({ reason }) => ({
  reason,
}));

export const devLoginAction = (raw: unknown) =>
  result(async () => {
    await setDevUser(getDb(), input.parseInput(input.devLoginInput, raw).userId);
    return null;
  });
