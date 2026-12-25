import type { EVENT_KINDS, ExpenseStatus } from "../../db/schema";
import { AppError } from "./errors";

export const ACTIONS = [
  "edit",
  "delete",
  "submit",
  "withdraw",
  "approve",
  "reject",
  "cancel_approval",
  "pay",
  "cancel_payment",
  "send_back",
  "reassign",
  "attach",
  "detach",
] as const;

export type Action = (typeof ACTIONS)[number];

type Row = {
  /** null 은 삭제 */
  next: ExpenseStatus | null;
  /** 마지막 결재 단계였을 때의 다음 상태 */
  whenLast?: ExpenseStatus;
  undo?: Action;
};

const submit: Row = { next: "submitted", undo: "withdraw" };

/** (지금 상태, 행동) → 다음 상태. 여기 없는 전환은 없다. 만들기는 상태가 없어 표 밖이다. */
export const TRANSITIONS: Record<ExpenseStatus, Partial<Record<Action, Row>>> = {
  draft: {
    edit: { next: "draft" },
    delete: { next: null },
    submit,
    attach: { next: "draft" },
    detach: { next: "draft" },
  },
  submitted: {
    withdraw: { next: "draft" },
    approve: { next: "submitted", whenLast: "approved", undo: "cancel_approval" },
    reject: { next: "rejected" },
    cancel_approval: { next: "submitted" },
    reassign: { next: "submitted" },
  },
  approved: {
    cancel_approval: { next: "submitted" },
    pay: { next: "paid", undo: "cancel_payment" },
    send_back: { next: "rejected" },
    reassign: { next: "approved" },
  },
  rejected: {
    edit: { next: "rejected" },
    submit,
    attach: { next: "rejected" },
    detach: { next: "rejected" },
  },
  paid: { cancel_payment: { next: "approved" } },
};

export function lookup(status: ExpenseStatus, action: Action): Row {
  const row = TRANSITIONS[status][action];
  if (!row) throw new AppError("INVALID_STATE");
  return row;
}

type Step = { id: number; seq: number; isPay: boolean };
type Event = { id: number; stepId: number; actorId: number; kind: (typeof EVENT_KINDS)[number] };

/**
 * 이번 회차의 단계·결정에서 권한 판정에 필요한 사실을 뽑는다. 상태와 차례는 expenses 칸이 정본이고,
 * steps 는 seq 순, events 는 id 순이어야 한다.
 */
export function approvalState<S extends Step>(
  expense: { status: ExpenseStatus; currentSeq: number | null },
  steps: readonly S[],
  events: readonly Event[],
) {
  // 지급 단계는 맨 끝 하나라 승인 단계의 수가 곧 마지막 승인 순번이다. current 는 approved 면 지급 단계다.
  const lastSeq = steps.filter((s) => !s.isPay).length;
  const current = steps.find((s) => s.seq === expense.currentSeq) ?? null;
  // 지급 단계는 승인이 끝난 뒤에만 차례가 온다(반려·진행 중 회차의 지급 담당자에게는 아무 권한도 없다).
  const paying = expense.status === "approved" || expense.status === "paid";
  const payStep = (paying && steps.find((s) => s.isPay)) || null;
  // 되돌릴 수 있는 것은 직전 단계의 승인뿐(그다음 차례가 아직 손대지 않았다).
  const undoSeq =
    expense.status === "approved" ? lastSeq : current ? current.seq - 1 : null;
  const undoStep = steps.find((s) => s.seq === undoSeq);
  const last = events.filter((e) => e.stepId === undoStep?.id && e.kind === "approved").at(-1);
  return {
    current,
    payStep,
    lastSeq,
    approvedInRound: events.some((e) => e.kind === "approved"),
    undo: undoStep && last ? { seq: undoStep.seq, actorId: last.actorId } : null,
  };
}

/** 결재나 지급이 남은 상태. */
export const IN_FLIGHT = ["submitted", "approved"] as const satisfies readonly ExpenseStatus[];
