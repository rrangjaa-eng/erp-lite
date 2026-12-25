import { z } from "zod";
import { getDb, type Db, type Tx } from "../../db/client";
import { systemClock, type Clock } from "../time";
import { result } from "./errors";
import { attachEvidence, commit, readEvidence } from "./evidence";
import * as input from "./input";
import type { Action } from "./machine";
import { payMany } from "./pay-many";
import type { Actor } from "./permissions";
import { revealAccount } from "./queries";
import { currentActor, setDevUser } from "./session";
import { createExpense, transition, type TransitionInput } from "./transition";

export type { Result } from "./errors";

/** 서버 행동의 공통 순서: 입력 파싱 → 로그인 사용자 → fn. */
export function request<S extends z.ZodType, T>(
  schema: S,
  fn: (db: Db, actor: Actor, clock: Clock, data: z.output<S>) => Promise<T>,
) {
  return (raw: unknown) =>
    result(async () => {
      const data = input.parseInput(schema, raw);
      const db = getDb();
      return fn(db, await currentActor(db), systemClock, data);
    });
}

/** 서버 행동 하나 = 트랜잭션 하나. 여러 건 지급만 건마다 트랜잭션이다. */
function action<S extends z.ZodType, T>(
  schema: S,
  fn: (tx: Tx, actor: Actor, clock: Clock, data: z.output<S>) => Promise<T>,
) {
  return request(schema, (db, actor, clock, data) =>
    db.transaction((tx) => fn(tx, actor, clock, data)),
  );
}

function step<S extends z.ZodType<{ expenseId: number; version: number }>>(
  name: Action,
  schema: S,
  extra: (data: z.output<S>) => Omit<TransitionInput, "version"> = () => ({}),
) {
  return request(schema, (db, actor, clock, data) =>
    commit(db, (tx) =>
      transition(tx, data.expenseId, name, actor, clock, {
        ...extra(data),
        version: data.version,
      }),
    ),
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
export const payAction = step("pay", input.payInput, ({ payDate }) => ({ payDate }));
export const payManyAction = request(input.payManyInput, payMany);
export const cancelPaymentAction = step("cancel_payment", input.cancelPaymentInput, ({ reason }) => ({
  reason,
}));
export const revealAccountAction = action(input.expenseRefInput, (tx, actor, _clock, data) =>
  revealAccount(tx, actor, data.expenseId),
);
// 파일 검증은 attachEvidence 가 한다.
export const attachEvidenceAction = request(z.unknown(), attachEvidence);
export const detachEvidenceAction = step("detach", input.detachInput, ({ fileId }) => ({ fileId }));
export const downloadEvidenceAction = request(input.fileRefInput, (db, actor, _clock, data) =>
  readEvidence(db, actor, data.id),
);

export const devLoginAction = (raw: unknown) =>
  result(async () => {
    await setDevUser(getDb(), input.parseInput(input.devLoginInput, raw).userId);
    return null;
  });
