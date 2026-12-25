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
} from "../../db/schema";
import { EVIDENCE_MAX_FILES } from "../limits";
import { todayKst, type Clock } from "../time";
import { loadActor } from "./access";
import { taxFor } from "./amounts";
import { AppError } from "./errors";
import { assertPayDate, type expenseInput } from "./input";
import { lockQualifications } from "./lock";
import { approvalState, lookup, type Action } from "./machine";
import { can, visibleTo, type Actor, type Facts } from "./permissions";
import { receiverQualified, stepQualified } from "./qualify";
import { stepRound } from "./rounds";
import { assertChoosable, prepareSubmit } from "./submit";

export type TransitionInput = {
  version: number;
  data?: z.output<typeof expenseInput>;
  comment?: string;
  reason?: string;
  payDate?: string;
  /** attach: 저장소에 이미 쓴 파일 */
  file?: Pick<
    typeof evidenceFiles.$inferInsert,
    "fileName" | "mime" | "sizeBytes" | "sha256" | "storageKey"
  >;
  /** detach */
  fileId?: number;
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
  const undoStepId = roundSteps.find((s) => s.seq === state.undo?.seq)?.id;
  const may = (stepId: number | undefined, kind: (typeof approvalEvents.$inferInsert)["kind"]) =>
    sql`may_decide(${stepId ?? null}::int, ${actor.id}::int, ${kind})`;
  const [allowed] = await tx.execute<
    Pick<
      Facts,
      "manages" | "mayPay" | "mayReject" | "maySendBack" | "mayCancelApproval" | "mayCancelPayment"
    >
  >(sql`select
    may_pay(${expenseId}::int, ${expense.round}::int, ${actor.id}::int) as "mayPay",
    manages_expense(${actor.id}::int, ${expenseId}::int) as "manages",
    ${may(state.current?.id, "rejected")} as "mayReject",
    ${may(state.payStep?.id, "sent_back")} as "maySendBack",
    ${may(undoStepId, "cancelled")} as "mayCancelApproval",
    may_cancel_payment(${expenseId}::int, ${paid?.paidBy ?? null}::int, ${actor.id}::int)
      as "mayCancelPayment"`);
  const facts: Facts = {
    authorId: expense.authorId,
    round: expense.round,
    current: turn(state.current),
    payStep: turn(state.payStep),
    approvedInRound: state.approvedInRound,
    ...allowed!,
  };
  const round = rounds.find((r) => r.round === expense.round);
  return { actor, expense, round, rounds, steps, events, roundSteps, state, facts };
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
  const { actor, expense: e, round, roundSteps, state, facts } = await loadExpense(
    tx,
    who,
    expenseId,
  );
  if (e.version !== input.version) throw new AppError("CONFLICT");
  const row = lookup(e.status, action);
  const today = todayKst(clock);
  const now = clock.now();
  const denied = can(actor, action, facts);
  if (denied) throw new AppError(denied);

  let status = row.next;
  let patch: Partial<typeof expenses.$inferInsert> = {};
  // 딸린 줄은 expenses 줄을 잠근 뒤에 쓴다.
  let write: () => PromiseLike<unknown> = async () => {};
  const extra: { paymentId?: number; removedKeys?: string[] } = {};
  const event = (seq: number, kind: "approved" | "rejected" | "cancelled" | "sent_back", comment?: string) => {
    const stepId = roundSteps.find((s) => s.seq === seq)!.id;
    return () =>
      tx.insert(approvalEvents).values({ stepId, kind, actorId: actor.id, comment, at: now });
  };
  const required = (value: string | undefined, field: string) => {
    if (!value?.trim()) throw new AppError("COMMENT_REQUIRED", field);
    return value.trim();
  };

  switch (action) {
    case "edit":
      if (!input.data) throw new AppError("INVALID_INPUT");
      await assertChoosable(tx, input.data);
      patch = input.data;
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
    case "approve": {
      const seq = state.current!.seq;
      const last = seq === state.lastSeq;
      if (last) status = row.whenLast!;
      // 마지막 승인 다음 순번이 지급 단계다.
      patch = { currentSeq: seq + 1 };
      write = event(seq, "approved");
      break;
    }
    case "reject":
      patch = { currentSeq: null };
      write = event(state.current!.seq, "rejected", required(input.comment, "comment"));
      break;
    case "send_back":
      patch = { currentSeq: null };
      write = event(state.current!.seq, "sent_back", required(input.reason, "reason"));
      break;
    case "cancel_approval":
      patch = { currentSeq: state.undo!.seq };
      write = event(state.undo!.seq, "cancelled");
      break;
    case "pay": {
      const { payDate } = input;
      // 승인 상태면 이번 회차가 반드시 있다. 지급은 회차에 박힌 내용으로만 한다.
      const submitted = round!;
      assertPayDate(payDate, submitted.submittedAt, clock);
      const { tax, inputs } = await taxFor(tx, submitted, payDate);
      // 아직 시작하지 않은 세율은 바뀔 수 있어 확정에 쓰지 않는다(지출 §5-2). 미래는 미리보기만.
      if (inputs.rateDate > today) throw new AppError("TAX_DATE_IN_FUTURE");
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
      write = () =>
        tx.insert(approvalEvents).values({
          stepId,
          kind: "reassign",
          actorId: actor.id,
          fromActorId,
          toActorId: toUserId,
          at: now,
        });
      break;
    }
    case "attach": {
      const { file } = input;
      if (!file) throw new AppError("INVALID_INPUT", "file");
      write = async () => {
        // 아래 UPDATE 가 지출결의 줄을 잠근 뒤라, 세는 사이에 다른 올리기가 끼지 못한다.
        const next = and(eq(evidenceFiles.expenseId, e.id), eq(evidenceFiles.inNextRound, true));
        const count = await tx.$count(evidenceFiles, next);
        if (count >= EVIDENCE_MAX_FILES) throw new AppError("INVALID_INPUT", "file");
        await tx
          .insert(evidenceFiles)
          .values({ ...file, expenseId: e.id, uploadedBy: actor.id, uploadedAt: now });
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
        .set({ ...patch, status, version, updatedAt: now })
        .where(locked)
        .returning({ id: expenses.id })
    : await tx.delete(expenses).where(locked).returning({ id: expenses.id });
  if (changed.length === 0) throw new AppError("CONFLICT");
  await write();
  return { id: e.id, version, ...extra };
}
