import { and, asc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { z } from "zod";
import type { Tx } from "../../db/client";
import {
  approvalEvents,
  approvalSteps,
  evidenceFiles,
  expenseRoundFiles,
  expenseRounds,
  expenses,
  payments,
  VAT_DEDUCTIBILITY,
} from "../../db/schema";
import { EVIDENCE_MAX_FILES } from "../limits";
import type { Won } from "../money/types";
import type { Clock } from "../time";
import { loadActor } from "./access";
import { assertExpected, expectedOf, taxFor, type Expected } from "./amounts";
import { AppError } from "./errors";
import { assertPayDate, assertRateStarted, trimText, type expenseInput } from "./input";
import { lockQualifications } from "./lock";
import { approvalState, lookup, type Action } from "./machine";
import {
  can,
  seesCurrent,
  visibleRounds,
  visibleTo,
  type Actor,
  type Facts,
} from "./permissions";
import { receiverQualified, stepQualified } from "./qualify";
import { stepRound } from "./rounds";
import { assertChoosable, prepareSubmit } from "./submit";

export type TransitionInput = {
  version: number;
  data?: z.output<typeof expenseInput>;
  comment?: string;
  reason?: string;
  payDate?: string;
  /** pay: 담당자가 본 예상값 */
  expected?: Expected;
  /** attach: 저장소에 이미 쓴 파일 */
  file?: Pick<
    typeof evidenceFiles.$inferInsert,
    "fileName" | "mime" | "sizeBytes" | "sha256" | "storageKey" | "isAccountDoc"
  >;
  /** attach: 뺐던 파일을 다시 넣기 */
  reattachFileId?: number;
  /** detach */
  fileId?: number;
  /** set_vat_deductibility */
  vatDeductibility?: (typeof VAT_DEDUCTIBILITY)[number];
  /** reassign: 넘겨받는 사람 */
  toUserId?: number;
};

export async function createExpense(
  tx: Tx,
  actor: Actor,
  clock: Clock,
  data: z.output<typeof expenseInput>,
) {
  const { caps } = await loadActor(tx, actor.id);
  if (!caps.has("expense.create")) throw new AppError("FORBIDDEN");
  await assertChoosable(tx, data);
  const now = clock.now();
  const [made] = await tx
    .insert(expenses)
    .values({ ...data, authorId: actor.id, status: "draft", createdAt: now, updatedAt: now })
    .returning({ id: expenses.id, version: expenses.version });
  return made!;
}

/**
 * 조회 거름을 거쳐 한 건과 회차·결재 줄을 읽는다. 안 보이면 NOT_FOUND.
 * 사람과 능력은 여기서 다시 읽는다(로그인 뒤 비활성·해제된 것이 바로 먹게).
 */
export async function loadExpense(tx: Tx, who: Actor, expenseId: number) {
  const actor = await loadActor(tx, who.id);
  const [expense] = await tx
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), visibleTo(actor)));
  if (!expense) throw new AppError("NOT_FOUND");
  const rounds = await tx
    .select()
    .from(expenseRounds)
    .where(eq(expenseRounds.expenseId, expenseId))
    .orderBy(asc(expenseRounds.round));
  const steps = await tx
    .select()
    .from(approvalSteps)
    .where(eq(approvalSteps.expenseId, expenseId))
    .orderBy(asc(approvalSteps.round), asc(approvalSteps.seq));
  const stepIds = steps.map((s) => s.id);
  const events = await tx
    .select()
    .from(approvalEvents)
    .where(inArray(approvalEvents.stepId, stepIds))
    .orderBy(asc(approvalEvents.id));
  const [paid] = await tx
    .select({ paidBy: payments.paidBy })
    .from(payments)
    .where(and(eq(payments.expenseId, expenseId), isNull(payments.cancelledAt)));
  const qualified = await tx
    .select({ id: approvalSteps.id })
    .from(approvalSteps)
    .innerJoin(expenseRounds, stepRound)
    .innerJoin(expenses, eq(expenses.id, approvalSteps.expenseId))
    .where(
      and(
        eq(expenses.id, expenseId),
        eq(approvalSteps.round, expenses.round),
        stepQualified(approvalSteps, expenseRounds, expenses, actor.id),
      ),
    );

  const roundSteps = steps.filter((s) => s.round === expense.round);
  const ids = new Set(roundSteps.map((s) => s.id));
  const state = approvalState(expense, roundSteps, events.filter((e) => ids.has(e.stepId)));
  const mine = new Set(qualified.map((s) => s.id));
  const turn = (step: (typeof steps)[number] | null) =>
    step && { stepId: step.id, actorId: step.actorId, qualified: mine.has(step.id) };
  const may = (stepId: number | undefined, kind: (typeof approvalEvents.$inferInsert)["kind"]) =>
    sql`may_decide(${stepId ?? null}::int, ${actor.id}::int, ${kind})`;
  const [allowed] = await tx.execute<
    Pick<
      Facts,
      | "manages"
      | "mayPay"
      | "mayApprove"
      | "mayReject"
      | "maySendBack"
      | "mayCancelApproval"
      | "mayCancelPayment"
    >
  >(sql`select
    may_pay(${expenseId}::int, ${expense.round}::int, ${actor.id}::int) as "mayPay",
    manages_expense(${actor.id}::int, ${expenseId}::int) as "manages",
    ${may(state.current?.id, "approved")} as "mayApprove",
    ${may(state.current?.id, "rejected")} as "mayReject",
    ${may(state.payStep?.id, "sent_back")} as "maySendBack",
    ${may(state.undo?.id, "cancelled")} as "mayCancelApproval",
    may_cancel_payment(${expenseId}::int, ${paid?.paidBy ?? null}::int, ${actor.id}::int)
      as "mayCancelPayment"`);
  const facts: Facts = {
    authorId: expense.authorId,
    round: expense.round,
    current: turn(state.current),
    payStep: turn(state.payStep),
    anyApprovalRecord: state.anyApprovalRecord,
    ...allowed!,
  };
  const round = rounds.find((r) => r.round === expense.round);
  const seen = await tx
    .select({ round: expenseRounds.round })
    .from(expenseRounds)
    .where(and(eq(expenseRounds.expenseId, expenseId), visibleRounds(actor)))
    .orderBy(asc(expenseRounds.round));
  const view = {
    current: seesCurrent(actor, expense.authorId),
    rounds: seen.map((r) => r.round),
  };
  return { actor, expense, round, rounds, steps, events, roundSteps, state, facts, view };
}

/** 파일 줄을 지우고 저장 키를 돌려준다. 저장물은 커밋 뒤에 지운다(evidence.ts 의 commit). */
async function removeFiles(tx: Tx, which: SQL | undefined) {
  const gone = await tx
    .delete(evidenceFiles)
    .where(which)
    .returning({ key: evidenceFiles.storageKey });
  return gone.map((f) => f.key);
}

/** 낸 적 있는 파일은 다음 회차에서만 빼고, 아니면 지운다. 지운 저장 키를 돌려준다. */
async function detach(tx: Tx, expenseId: number, fileId: number) {
  const mine = and(eq(evidenceFiles.id, fileId), eq(evidenceFiles.expenseId, expenseId));
  const [file] = await tx.select().from(evidenceFiles).where(mine);
  if (!file?.inNextRound) throw new AppError("NOT_FOUND");
  const sent = await tx.$count(expenseRoundFiles, eq(expenseRoundFiles.fileId, fileId));
  if (sent === 0) return removeFiles(tx, mine);
  await tx.update(evidenceFiles).set({ inNextRound: false }).where(mine);
  return [];
}

/** 뺐던 내 파일을 다음 회차에 다시 넣는다. */
async function reattach(tx: Tx, expenseId: number, fileId: number) {
  const back = await tx
    .update(evidenceFiles)
    .set({ inNextRound: true })
    .where(
      and(
        eq(evidenceFiles.id, fileId),
        eq(evidenceFiles.expenseId, expenseId),
        eq(evidenceFiles.inNextRound, false),
      ),
    )
    .returning({ id: evidenceFiles.id });
  if (back.length === 0) throw new AppError("NOT_FOUND");
}

/**
 * 만들기를 뺀 모든 쓰기의 유일한 길. 상태 표 → can() → 버전 잠금 UPDATE → 딸린 줄 쓰기.
 * 반드시 트랜잭션 안에서 부른다.
 */
export async function transition(
  tx: Tx,
  expenseId: number,
  action: Action,
  who: Actor,
  clock: Clock,
  input: TransitionInput,
) {
  // 자격(stepQualified·능력)은 잠근 뒤에 읽고, 커밋까지 관리자 쓰기를 세운다.
  await lockQualifications(tx);
  // 읽기 전에 지출결의 줄을 잡는다. 읽는 사이에 다른 결정이 확정되면 옛 version 과 새 판정이 섞인다.
  await tx.execute(sql`select lock_expense_records(${expenseId}::int)`);
  const { actor, expense: e, round, state, facts } = await loadExpense(
    tx,
    who,
    expenseId,
  );
  if (e.version !== input.version) throw new AppError("CONFLICT");
  const row = lookup(e.status, action);
  const now = clock.now();
  const denied = can(actor, action, facts);
  if (denied) throw new AppError(denied);

  let status = row.next;
  let patch: Partial<typeof expenses.$inferInsert> = {};
  // 딸린 줄은 expenses 줄을 잠근 뒤에 쓴다.
  let write: () => PromiseLike<unknown> = async () => {};
  const extra: { paymentId?: number; payable?: Won; removedKeys?: string[] } = {};
  // 결재 기록을 넣는 행동은 상태 칸과 version 을 기록 트리거가 고친다(0001_guards). 앱은 올리지 않는다.
  let recorded = false;
  const record = (values: Omit<typeof approvalEvents.$inferInsert, "actorId" | "at">) => {
    recorded = true;
    return () => tx.insert(approvalEvents).values({ ...values, actorId: actor.id, at: now });
  };
  const decide = (
    stepId: number,
    kind: "approved" | "rejected" | "cancelled" | "sent_back",
    comment?: string,
  ) => {
    status = e.status;
    return record({ stepId, kind, comment });
  };
  const required = (value: string | undefined, field: string) => {
    const reason = trimText(value ?? "");
    if (!reason) throw new AppError("COMMENT_REQUIRED", field);
    return reason;
  };

  switch (action) {
    case "edit":
      if (!input.data) throw new AppError("INVALID_INPUT");
      await assertChoosable(tx, input.data);
      patch = input.data;
      break;
    case "set_vat_deductibility":
      if (!input.vatDeductibility) throw new AppError("INVALID_INPUT", "value");
      patch = { vatDeductibility: input.vatDeductibility };
      break;
    case "delete":
      // 파일 줄은 expenses 를 가리키므로 먼저 지운다. 잠금에 실패하면 함께 되돌아간다.
      extra.removedKeys = await removeFiles(tx, eq(evidenceFiles.expenseId, e.id));
      break;
    case "withdraw":
      patch = { currentSeq: null };
      break;
    case "submit":
      ({ patch, write } = await prepareSubmit(tx, e, clock));
      break;
    case "approve":
      write = decide(facts.current!.stepId, "approved");
      break;
    case "reject":
      write = decide(facts.current!.stepId, "rejected", required(input.comment, "comment"));
      break;
    case "send_back":
      write = decide(state.current!.id, "sent_back", required(input.reason, "reason"));
      break;
    case "cancel_approval":
      write = decide(state.undo!.id, "cancelled");
      break;
    case "pay": {
      const { payDate } = input;
      // 승인 상태면 이번 회차가 반드시 있다. 지급은 회차에 박힌 내용으로만 한다.
      const submitted = round!;
      assertPayDate(payDate, submitted.submittedAt, clock);
      const { tax, inputs } = await taxFor(tx, submitted, payDate);
      assertRateStarted(inputs.rateDate, clock);
      if (!input.expected) throw new AppError("INVALID_INPUT", "expected");
      assertExpected(input.expected, expectedOf(submitted.round, payDate, inputs, tax));
      extra.payable = tax.payable;
      patch = { currentSeq: null };
      write = async () => {
        const [paid] = await tx
          .insert(payments)
          .values({
            expenseId: e.id,
            round: submitted.round,
            ...tax,
            payDate,
            taxInputs: inputs,
            paidAt: now,
            paidBy: actor.id,
          })
          .returning({ id: payments.id });
        extra.paymentId = paid!.id;
      };
      break;
    }
    case "cancel_payment": {
      const cancelReason = required(input.reason, "reason");
      patch = { currentSeq: state.payStep!.seq };
      write = () =>
        tx
          .update(payments)
          .set({ cancelledAt: now, cancelledBy: actor.id, cancelReason })
          .where(and(eq(payments.expenseId, e.id), isNull(payments.cancelledAt)));
      break;
    }
    case "reassign": {
      const { toUserId } = input;
      const { stepId, actorId: fromActorId } = facts.current!;
      if (!toUserId || toUserId === fromActorId) throw new AppError("INVALID_INPUT", "toUserId");
      // 트리거가 같은 함수로 다시 본다. 여기서는 오류를 코드로 알려 주려고 먼저 읽는다.
      const [found] = await tx.execute<{ ok: boolean }>(
        sql`select ${receiverQualified(stepId, toUserId)} as ok`,
      );
      if (!found?.ok) throw new AppError("STEP_NOT_QUALIFIED", "toUserId");
      write = record({ stepId, kind: "reassign", fromActorId, toActorId: toUserId });
      break;
    }
    case "attach": {
      const { file, reattachFileId } = input;
      if (!file === !reattachFileId) throw new AppError("INVALID_INPUT", "file");
      write = async () => {
        // 아래 UPDATE 가 지출결의 줄을 잠근 뒤라, 세는 사이에 다른 올리기가 끼지 못한다.
        const next = and(eq(evidenceFiles.expenseId, e.id), eq(evidenceFiles.inNextRound, true));
        const count = await tx.$count(evidenceFiles, next);
        if (count >= EVIDENCE_MAX_FILES) throw new AppError("INVALID_INPUT", "file");
        if (file) {
          await tx
            .insert(evidenceFiles)
            .values({ ...file, expenseId: e.id, uploadedBy: actor.id, uploadedAt: now });
        } else {
          await reattach(tx, e.id, reattachFileId!);
        }
      };
      break;
    }
    case "detach": {
      const { fileId } = input;
      if (!fileId) throw new AppError("INVALID_INPUT", "fileId");
      write = async () => {
        extra.removedKeys = await detach(tx, e.id, fileId);
      };
      break;
    }
    default: {
      const unknown: never = action;
      return unknown;
    }
  }

  const locked = and(
    eq(expenses.id, e.id),
    eq(expenses.status, e.status),
    eq(expenses.version, e.version),
  );
  const version = e.version + 1;
  const changed = status
    ? await tx
        .update(expenses)
        .set({ ...patch, status, version: recorded ? e.version : version, updatedAt: now })
        .where(locked)
        .returning({ id: expenses.id })
    : await tx.delete(expenses).where(locked).returning({ id: expenses.id });
  if (changed.length === 0) throw new AppError("CONFLICT");
  await write();
  return { id: e.id, version, ...extra };
}
