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
  "set_vat_deductibility",
] as const;

export type Action = (typeof ACTIONS)[number];

type Row = {
  /** null 은 삭제 */
  next: ExpenseStatus | null;
  undo?: Action;
};

const submit: Row = { next: "submitted", undo: "withdraw" };

/**
 * (지금 상태, 행동) → 다음 상태. 여기 없는 전환은 없다. 만들기는 상태가 없어 표 밖이다.
 * 결재 결정(승인·반려·승인 취소·돌려보내기)의 상태 칸은 결재 기록 트리거가 고친다(0001_guards).
 */
export const TRANSITIONS: Record<ExpenseStatus, Partial<Record<Action, Row>>> = {
  draft: {
    edit: { next: "draft" },
    delete: { next: null },
    submit,
    attach: { next: "draft" },
    detach: { next: "draft" },
    set_vat_deductibility: { next: "draft" },
  },
  submitted: {
    withdraw: { next: "draft" },
    approve: { next: "submitted", undo: "cancel_approval" },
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
    set_vat_deductibility: { next: "rejected" },
  },
  paid: { cancel_payment: { next: "approved" } },
};

export function lookup(status: ExpenseStatus, action: Action): Row {
  const row = TRANSITIONS[status][action];
  if (!row) throw new AppError("INVALID_STATE");
  return row;
}

type Step = { id: number; seq: number; isPay: boolean; approvedBy: number | null };
type Event = { stepId: number; kind: (typeof EVENT_KINDS)[number] };

/**
 * 이번 회차의 단계에서 권한 판정에 필요한 사실을 뽑는다. 상태·차례는 expenses 칸, 승인은 단계의 칸이 정본이다.
 * 기록은 「이번 회차에 승인한 적이 있나」(회수 규칙, D-008) 하나에만 쓴다. steps 는 seq 순이어야 한다.
 */
export function approvalState<S extends Step>(
  expense: { status: ExpenseStatus; currentSeq: number | null },
  steps: readonly S[],
  events: readonly Event[],
) {
  // current 는 approved 면 지급 단계다.
  const current = steps.find((s) => s.seq === expense.currentSeq) ?? null;
  // 지급 단계는 승인이 끝난 뒤에만 차례가 온다(반려·진행 중 회차의 지급 담당자에게는 아무 권한도 없다).
  const paying = expense.status === "approved" || expense.status === "paid";
  const payStep = (paying && steps.find((s) => s.isPay)) || null;
  // 되돌릴 수 있는 것은 지금 차례 바로 앞 단계의 승인뿐(may_decide 와 같은 자리, 누가는 거기서 본다).
  const undo =
    (current && steps.find((s) => s.seq === current.seq - 1 && s.approvedBy !== null)) ?? null;
  return {
    current,
    payStep,
    // D-008: 취소한 승인도 센다(그 회차는 회수할 수 없다). 「끝난 승인」과는 다른 정의다.
    anyApprovalRecord: events.some((e) => e.kind === "approved"),
    undo,
  };
}

/** 결재나 지급이 남은 상태. */
export const IN_FLIGHT = ["submitted", "approved"] as const satisfies readonly ExpenseStatus[];

/** 작성자의 목록에서 그 건이 놓이는 갈래. 화면은 상태 이름 대신 이 갈래를 본다. */
export const AUTHOR_STAGE = {
  draft: "writing",
  submitted: "going",
  approved: "going",
  rejected: "returned",
  paid: "done",
} as const satisfies Record<ExpenseStatus, "writing" | "going" | "returned" | "done">;
