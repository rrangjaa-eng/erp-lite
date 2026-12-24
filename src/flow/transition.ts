import { and, asc, eq, inArray, isNull, type SQL } from "drizzle-orm";
import type { z } from "zod";
import type { Tx } from "../../db/client";
import {
  approvalEvents,
  approvalSteps,
  evidenceFiles,
  expenses,
  payments,
} from "../../db/schema";
import { EVIDENCE_MAX_FILES } from "../limits";
import { todayKst, type Clock } from "../time";
import { taxFor } from "./amounts";
import { AppError } from "./errors";
import { assertPayDate, type expenseInput } from "./input";
import { approvalState, lookup, type Action } from "./machine";
import { buildRoute, can, findAdminIds, findTeamLeadOf, visibleTo, type Actor } from "./permissions";
import { settingOn } from "./rates";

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
};

type Expense = typeof expenses.$inferSelect;

const NO_PREVIEW = {
  previewVat: null,
  previewWithholding: null,
  previewCompanyBorne: null,
  previewPayable: null,
  previewFormula: null,
};

export async function createExpense(
  tx: Tx,
  actor: Actor,
  clock: Clock,
  data: z.output<typeof expenseInput>,
) {
  const now = clock.now();
  const [made] = await tx
    .insert(expenses)
    .values({ ...data, authorId: actor.id, status: "draft", createdAt: now, updatedAt: now })
    .returning({ id: expenses.id, version: expenses.version });
  return made!;
}

/** 조회 거름을 거쳐 한 건과 이번 회차의 결재 줄을 읽는다. 안 보이면 NOT_FOUND. */
export async function loadExpense(tx: Tx, actor: Actor, expenseId: number) {
  const [expense] = await tx
    .select()
    .from(expenses)
    .where(and(eq(expenses.id, expenseId), visibleTo(actor)));
  if (!expense) throw new AppError("NOT_FOUND");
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

  const roundSteps = steps.filter((s) => s.round === expense.round);
  const ids = new Set(roundSteps.map((s) => s.id));
  const state = approvalState(expense, roundSteps, events.filter((e) => ids.has(e.stepId)));
  const facts = {
    authorId: expense.authorId,
    round: expense.round,
    payerId: expense.payerId,
    current: state.current,
    approvedInRound: state.approvedInRound,
    undoActorId: state.undo?.actorId ?? null,
  };
  return { expense, steps, events, roundSteps, state, facts };
}

/** 제출: 결재 줄·지급자를 박고 오늘 기준 미리보기 세금을 저장한다. */
async function prepareSubmit(tx: Tx, e: Expense, today: string, now: Date) {
  const { steps, payerId } = buildRoute({
    route: await settingOn(tx, "approval_route", today),
    authorId: e.authorId,
    leadId: await findTeamLeadOf(tx, e.authorId),
    officerId: await settingOn(tx, "finance_officer_id", today),
    adminIds: await findAdminIds(tx),
    allowSelf: await settingOn(tx, "allow_self_approval", today),
  });
  const { tax } = await taxFor(tx, e, today);
  const round = e.round + 1;
  return {
    patch: {
      round,
      payerId,
      currentSeq: 1,
      submittedAt: now,
      previewVat: tax.vat,
      previewWithholding: tax.withholding,
      previewCompanyBorne: tax.companyBorne,
      previewPayable: tax.payable,
      previewFormula: tax.formula,
    },
    write: () =>
      tx.insert(approvalSteps).values(
        steps.map((s, i) => ({
          expenseId: e.id,
          round,
          seq: i + 1,
          approverRole: s.role,
          approverId: s.approverId,
        })),
      ),
  };
}

/** 파일 줄을 지우고 저장 키를 돌려준다. 저장물은 커밋 뒤에 지운다(evidence.ts 의 commit). */
async function removeFiles(tx: Tx, which: SQL | undefined) {
  const gone = await tx
    .delete(evidenceFiles)
    .where(which)
    .returning({ key: evidenceFiles.storageKey });
  return gone.map((f) => f.key);
}

/**
 * 만들기를 뺀 모든 쓰기의 유일한 길. 상태 표 → can() → 버전 잠금 UPDATE → 딸린 줄 쓰기.
 * 반드시 트랜잭션 안에서 부른다.
 */
export async function transition(
  tx: Tx,
  expenseId: number,
  action: Action,
  actor: Actor,
  clock: Clock,
  input: TransitionInput,
) {
  const { expense: e, roundSteps, state, facts } = await loadExpense(tx, actor, expenseId);
  if (e.version !== input.version) throw new AppError("CONFLICT");
  const row = lookup(e.status, action);
  const today = todayKst(clock);
  const now = clock.now();
  const allowSelf = await settingOn(tx, "allow_self_approval", today);
  const denied = can(actor, action, facts, { allowSelf });
  if (denied) throw new AppError(denied);

  let status = row.next;
  let patch: Partial<typeof expenses.$inferInsert> = {};
  // 딸린 줄은 expenses 줄을 잠근 뒤에 쓴다.
  let write: () => PromiseLike<unknown> = async () => {};
  const extra: { paymentId?: number; removedKeys?: string[] } = {};
  const event = (seq: number, kind: "approved" | "rejected" | "cancelled", comment?: string) => {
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
      patch = { ...input.data, ...NO_PREVIEW };
      break;
    case "delete":
      // 파일 줄은 expenses 를 가리키므로 먼저 지운다. 잠금에 실패하면 함께 되돌아간다.
      extra.removedKeys = await removeFiles(tx, eq(evidenceFiles.expenseId, e.id));
      break;
    case "withdraw":
      patch = { currentSeq: null };
      break;
    case "submit":
      ({ patch, write } = await prepareSubmit(tx, e, today, now));
      break;
    case "approve": {
      const seq = state.current!.seq;
      const last = seq === state.lastSeq;
      if (last) status = row.whenLast!;
      patch = { currentSeq: last ? null : seq + 1 };
      write = event(seq, "approved");
      break;
    }
    case "reject":
      patch = { currentSeq: null };
      write = event(state.current!.seq, "rejected", required(input.comment, "comment"));
      break;
    case "cancel_approval":
      patch = { currentSeq: state.undo!.seq };
      write = event(state.undo!.seq, "cancelled");
      break;
    case "pay": {
      const { payDate } = input;
      assertPayDate(payDate, e.submittedAt!, clock);
      const { tax, inputs } = await taxFor(tx, e, payDate);
      const { vat, withholding, companyBorne, payable, formula } = tax;
      const { payeeBank, payeeAccountNo, payeeAccountHolder } = e;
      write = async () => {
        const [paid] = await tx
          .insert(payments)
          .values({
            expenseId: e.id,
            ...{ vat, withholding, companyBorne, payable, formula },
            ...{ payeeBank, payeeAccountNo, payeeAccountHolder },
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
      write = () =>
        tx
          .update(payments)
          .set({ cancelledAt: now, cancelledBy: actor.id, cancelReason })
          .where(and(eq(payments.expenseId, e.id), isNull(payments.cancelledAt)));
      break;
    }
    case "attach": {
      const { file } = input;
      if (!file) throw new AppError("INVALID_INPUT", "file");
      write = async () => {
        // 아래 UPDATE 가 지출결의 줄을 잠근 뒤라, 세는 사이에 다른 올리기가 끼지 못한다.
        const count = await tx.$count(evidenceFiles, eq(evidenceFiles.expenseId, e.id));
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
        const mine = and(eq(evidenceFiles.id, fileId), eq(evidenceFiles.expenseId, e.id));
        extra.removedKeys = await removeFiles(tx, mine);
        if (extra.removedKeys.length === 0) throw new AppError("NOT_FOUND");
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
