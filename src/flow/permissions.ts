import { and, eq, ne, or, sql, type SQL } from "drizzle-orm";
import type { Tx } from "../../db/client";
import { approvalSteps, expenses, users, type Role } from "../../db/schema";
import { AppError, type ErrorCode } from "./errors";
import type { Action } from "./machine";

export type Actor = { id: number; role: Role };

export type Facts = {
  authorId: number;
  round: number;
  payerId: number | null;
  /** 지금 차례의 단계. approverId 가 null 이면 관리자 단계. */
  current: { approverId: number | null } | null;
  approvedInRound: boolean;
  /** 되돌릴 수 있는 승인을 한 사람 */
  undoActorId: number | null;
};

/** 할 수 없으면 이유 코드. 상태가 맞는지는 전환 표(machine.ts)가 먼저 본다. */
export function can(
  actor: Actor,
  action: Action | "view_account",
  f: Facts,
  { allowSelf }: { allowSelf: boolean },
): ErrorCode | null {
  const isAuthor = actor.id === f.authorId;
  // eslint-disable-next-line no-restricted-syntax -- 과제 10에서 지움
  const isAdmin = actor.role === "admin";
  const notSelf = allowSelf || !isAuthor;
  const only = (ok: boolean) => (ok ? null : "FORBIDDEN");
  const isPayer = f.payerId === null ? isAdmin : actor.id === f.payerId;

  switch (action) {
    case "edit":
    case "submit":
    case "attach":
    case "detach":
      return only(isAuthor);
    case "view_account":
      // 계좌 번호 전체. 결재만 하는 사람과 finance 역할 열람자는 가린 번호만 본다.
      return only(isAuthor || isAdmin || actor.id === f.payerId);
    case "delete":
      // 결재 줄과 기록은 지우지 않으므로, 낸 적 있는 초안은 남는다.
      return only(isAuthor) ?? (f.round > 0 ? "HAS_HISTORY" : null);
    case "withdraw":
      return only(isAuthor) ?? (f.approvedInRound ? "ALREADY_APPROVED" : null);
    case "approve":
    case "reject": {
      if (!f.current) return "FORBIDDEN";
      const { approverId } = f.current;
      return only(notSelf && (approverId === null ? isAdmin : actor.id === approverId));
    }
    case "cancel_approval":
      return only(f.undoActorId === actor.id);
    case "pay":
      return only(notSelf && isPayer);
    case "cancel_payment":
      return only(notSelf && (isPayer || isAdmin));
    default: {
      const unknown: never = action;
      return unknown;
    }
  }
}

export type RouteInput = {
  route: readonly ("lead" | "finance")[];
  authorId: number;
  leadId: number | null;
  officerId: number | null;
  adminIds: readonly number[];
  allowSelf: boolean;
};

type RouteStep = { role: Role; approverId: number | null };

/** 제출 때 결재 줄과 지급자를 박는다(FOUNDATION 1-4). */
export function buildRoute(input: RouteInput) {
  const { authorId, leadId, officerId, allowSelf } = input;
  const eligible = (userId: number) => allowSelf || userId !== authorId;
  const adminStep: RouteStep = { role: "admin", approverId: null };

  const steps: RouteStep[] = [];
  for (const role of input.route) {
    if (role === "lead") {
      if (leadId === null) throw new AppError("NO_APPROVER");
      if (eligible(leadId)) steps.push({ role, approverId: leadId });
    } else if (officerId === null) {
      if (!steps.includes(adminStep)) steps.push(adminStep);
    } else if (eligible(officerId)) {
      steps.push({ role, approverId: officerId });
    }
  }
  if (steps.length === 0) steps.push(adminStep);

  const hasAdmin = input.adminIds.some(eligible);
  if (steps.includes(adminStep) && !hasAdmin) throw new AppError("NO_APPROVER");
  const payerId = officerId !== null && eligible(officerId) ? officerId : null;
  if (payerId === null && !hasAdmin) throw new AppError("NO_PAYER");
  return { steps, payerId };
}

export async function findTeamLeadOf(tx: Tx, userId: number): Promise<number | null> {
  const [lead] = await tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        eq(users.role, "lead"),
        eq(users.teamId, sql`(select team_id from ${users} where id = ${userId})`),
      ),
    );
  return lead ? lead.id : null;
}

export async function findAdminIds(tx: Tx): Promise<number[]> {
  const rows = await tx.select({ id: users.id }).from(users).where(eq(users.role, "admin"));
  return rows.map((r) => r.id);
}

/** 보는 범위의 유일한 자리. 목록·상세(404)·행동 전 조회가 함께 쓴다. */
export function visibleTo(actor: Actor): SQL | undefined {
  // eslint-disable-next-line no-restricted-syntax -- 과제 10에서 지움
  if (actor.role === "finance" || actor.role === "admin") return undefined;
  return or(
    eq(expenses.authorId, actor.id),
    eq(expenses.payerId, actor.id),
    sql`exists (select 1 from ${approvalSteps}
      where ${approvalSteps.expenseId} = ${expenses.id} and ${approvalSteps.approverId} = ${actor.id})`,
  );
}

/** 결재함: 지금 내 차례인 것. */
export function inboxFor(actor: Actor, allowSelf: boolean): SQL | undefined {
  const mine =
    // eslint-disable-next-line no-restricted-syntax -- 과제 10에서 지움
    actor.role === "admin"
      ? sql`(${approvalSteps.approverId} = ${actor.id} or ${approvalSteps.approverId} is null)`
      : sql`${approvalSteps.approverId} = ${actor.id}`;
  return and(
    eq(expenses.status, "submitted"),
    allowSelf ? undefined : ne(expenses.authorId, actor.id),
    sql`exists (select 1 from ${approvalSteps}
      where ${approvalSteps.expenseId} = ${expenses.id} and ${approvalSteps.round} = ${expenses.round}
        and ${approvalSteps.seq} = ${expenses.currentSeq} and ${mine})`,
  );
}

/** 지급 대상: 승인됐고 내가 지급할 수 있는 것. can() 의 "pay" 와 같은 규칙이다. */
export function payQueueFor(actor: Actor, allowSelf: boolean): SQL | undefined {
  const mine =
    // eslint-disable-next-line no-restricted-syntax -- 과제 10에서 지움
    actor.role === "admin"
      ? sql`(${expenses.payerId} = ${actor.id} or ${expenses.payerId} is null)`
      : eq(expenses.payerId, actor.id);
  return and(
    eq(expenses.status, "approved"),
    mine,
    allowSelf ? undefined : ne(expenses.authorId, actor.id),
  );
}
