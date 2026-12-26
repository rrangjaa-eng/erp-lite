import { z } from "zod";
import { getDb, snapshot, type Db, type Tx } from "../../db/client";
import { systemClock, type Clock } from "../time";
import { AppError, result } from "./errors";
import { attachEvidence, commit, readEvidence } from "./evidence";
import { formOptions, myExpenses, previewExpense } from "./expense-screen";
import { inboxDetail, inboxScreen } from "./inbox-screen";
import * as input from "./input";
import type { Action } from "./machine";
import { payPreview } from "./pay";
import { payMany } from "./pay-many";
import { payScreen } from "./pay-screen";
import type { Actor } from "./permissions";
import { revealAccount } from "./queries";
import { currentActor, endSession, setDevUser, startSession } from "./session";
import { createExpense, transition, type TransitionInput } from "./transition";

export type { Result } from "./errors";

/**
 * 화면이 읽는 것의 공통 순서: 로그인 사용자 → 한 시점을 읽는 트랜잭션에서 fn.
 * 읽기 전에 써야 하는 것(기한 지난 요청)은 prepare 로 따로 확정한다. 둘은 같은 시각을 본다.
 * prepare 는 쓰기라서 능력(allowed)을 함께 받아야 하고, 읽기·쓰기 전에 거른다.
 */
export function read<T>(
  fn: (tx: Tx, actor: Actor, clock: Clock) => Promise<T>,
  prepare?: {
    allowed: (actor: Actor) => boolean;
    write: (tx: Tx, clock: Clock) => Promise<unknown>;
  },
) {
  return () =>
    result(async () => {
      const db = getDb();
      const actor = await currentActor(db);
      const at = systemClock.now();
      const clock: Clock = { now: () => at };
      if (prepare) {
        if (!prepare.allowed(actor)) throw new AppError("FORBIDDEN");
        await db.transaction((tx) => prepare.write(tx, clock));
      }
      return snapshot(db, (tx) => fn(tx, actor, clock));
    });
}

/**
 * 서버 행동의 공통 순서: 입력 파싱 → 로그인 사용자 → 능력 → fn.
 * allowed 를 주면 대상을 읽기 전에 걸러, 능력 없는 사람은 대상이 무엇이든 같은 FORBIDDEN 이다.
 * 무엇을 바꿀 수 있는지는 쓰는 쪽이 잠금 뒤에 다시 판정한다.
 */
export function request<S extends z.ZodType, T>(
  schema: S,
  fn: (db: Db, actor: Actor, clock: Clock, data: z.output<S>) => Promise<T>,
  allowed: (actor: Actor) => boolean = () => true,
) {
  return (raw: unknown) =>
    result(async () => {
      const data = input.parseInput(schema, raw);
      const db = getDb();
      const actor = await currentActor(db);
      if (!allowed(actor)) throw new AppError("FORBIDDEN");
      return fn(db, actor, systemClock, data);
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
  allowed?: (actor: Actor) => boolean,
) {
  return request(
    schema,
    (db, actor, clock, data) =>
      commit(db, (tx) =>
        transition(tx, data.expenseId, name, actor, clock, {
          ...extra(data),
          version: data.version,
        }),
      ),
    allowed,
  );
}

/** 지급 단계는 pay 능력이 있어야만 맡는다(step_qualified). */
const pays = (actor: Actor) => actor.caps.has("pay");

/** 지출 화면은 쓸 수 있는 사람만. 대상을 읽기 전에 거른다. */
const creates = (actor: Actor) => actor.caps.has("expense.create");

export const myExpensesData = read(myExpenses);
// 지급 권한은 payScreen 이 대상을 읽기 전에 본다.
export const payData = read(payScreen);
// 결재함은 내 차례인 것만 주고, 상세는 보는 범위(getExpense)가 거른다. 결재하는 능력은 따로 없다.
export const inboxData = read(inboxScreen);
export const inboxDetailData = request(input.expenseRefInput, (db, actor, _clock, data) =>
  snapshot(db, (tx) => inboxDetail(tx, actor, data.expenseId)),
);
export const expenseFormData = request(
  input.formInput,
  (db, actor, clock, { expenseId }) =>
    snapshot(db, (tx) => formOptions(tx, actor, clock, expenseId)),
  creates,
);
export const previewExpenseAction = request(
  input.previewInput,
  (db, actor, clock, data) => snapshot(db, (tx) => previewExpense(tx, actor, clock, data)),
  creates,
);

export const createExpenseAction = action(input.expenseInput, createExpense);
export const editAction = step("edit", input.editInput, (data) => ({
  data: input.expenseInput.parse(data), // expenseId·version 을 떼어 낸다
}));
export const deleteAction = step("delete", input.refInput);
export const setVatDeductibilityAction = step("set_vat_deductibility", input.vatInput, ({ value }) => ({
  vatDeductibility: value,
}));
export const submitAction = step("submit", input.refInput, undefined, creates);
export const withdrawAction = step("withdraw", input.refInput);
export const approveAction = step("approve", input.refInput);
export const rejectAction = step("reject", input.rejectInput, ({ comment }) => ({ comment }));
/** 넘기기는 지출 관리 권한이 있어야만. 대상을 읽기 전에 거른다. */
const manages = (actor: Actor) => actor.caps.has("expense.manage");
/** 지급한 사람(pay)이나 지출 관리 권한. 돌려보내기·지급 취소가 같이 쓴다. 누구 것인지는 잠금 뒤에 다시 본다. */
const paysOrManages = (actor: Actor) => pays(actor) || manages(actor);
export const sendBackAction = step(
  "send_back",
  input.sendBackInput,
  ({ reason }) => ({ reason }),
  paysOrManages,
);
export const reassignAction = step(
  "reassign",
  input.reassignInput,
  ({ toUserId }) => ({ toUserId }),
  manages,
);
export const cancelApprovalAction = step("cancel_approval", input.refInput);
export const payAction = step(
  "pay",
  input.payInput,
  ({ payDate, expected }) => ({ payDate, expected }),
  pays,
);
export const payManyAction = request(input.payManyInput, payMany, pays);
export const payPreviewAction = request(
  input.payPreviewInput,
  (db, actor, clock, data) => snapshot(db, (tx) => payPreview(tx, actor, clock, data)),
  pays,
);
export const cancelPaymentAction = step(
  "cancel_payment",
  input.cancelPaymentInput,
  ({ reason }) => ({ reason }),
  paysOrManages,
);
export const revealAccountAction = request(input.revealAccountInput, (db, actor, _clock, data) =>
  snapshot(db, (tx) => revealAccount(tx, actor, data.expenseId, data.round)),
);
// 파일 검증은 attachEvidence 가 한다.
export const attachEvidenceAction = request(z.unknown(), attachEvidence);
export const detachEvidenceAction = step("detach", input.detachInput, ({ fileId }) => ({ fileId }));
export const reattachEvidenceAction = step("attach", input.reattachInput, ({ fileId }) => ({
  reattachFileId: fileId,
}));
export const downloadEvidenceAction = request(input.fileRefInput, (db, actor, _clock, data) =>
  readEvidence(db, actor, data.id),
);

/** 로그인·로그아웃은 로그인한 사람이 없어도 부른다. */
export const loginAction = (raw: unknown) =>
  result(async () => {
    await startSession(getDb(), input.parseInput(input.loginInput, raw));
    return null;
  });
export const logoutAction = () =>
  result(async () => {
    await endSession(getDb());
    return null;
  });

export const devLoginAction = (raw: unknown) =>
  result(async () => {
    await setDevUser(getDb(), input.parseInput(input.devLoginInput, raw).userId);
    return null;
  });
