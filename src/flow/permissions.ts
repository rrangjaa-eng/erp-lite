import { eq, or, sql, type SQL } from "drizzle-orm";
import { approvalEvents, approvalSteps, expenseRounds, expenses, payments } from "../../db/schema";
import type { Actor } from "./access";
import type { ErrorCode } from "./errors";
import { IN_FLIGHT, type Action } from "./machine";
import { stepQualified } from "./qualify";
import { stepRound } from "./rounds";

export type { Actor };

/** 박힌 담당자와, 그 사람이 지금도 자격이 있는지(qualify.ts). */
type Turn = { actorId: number; qualified: boolean };

export type Facts = {
  authorId: number;
  round: number;
  /** 지금 차례의 승인 단계 */
  current: (Turn & { stepId: number }) | null;
  /** 승인이 끝난 회차의 지급 단계 */
  payStep: Turn | null;
  /** may_pay: 이번 회차를 지금 지급할 수 있다 */
  mayPay: boolean;
  anyApprovalRecord: boolean;
  // 아래는 DB 트리거와 같은 SQL 함수의 답이다(0001_guards). TS 에서 다시 판정하지 않는다.
  /** manages_expense: 작성자 아닌 expense.manage */
  manages: boolean;
  /** may_decide: 지금 단계를 승인·반려·돌려보내기, 직전 승인을 취소 */
  mayApprove: boolean;
  mayReject: boolean;
  maySendBack: boolean;
  mayCancelApproval: boolean;
  /** may_cancel_payment: 살아 있는 지급의 취소 */
  mayCancelPayment: boolean;
};

const turn = (actor: Actor, step: Turn | null): ErrorCode | null => {
  if (step?.actorId !== actor.id) return "FORBIDDEN";
  return step.qualified ? null : "STEP_NOT_QUALIFIED";
};

/** may_decide·may_pay 가 거짓일 때의 이유. 담당자인데 자격을 잃은 것만 따로 알려 준다. */
const refusal = (actor: Actor, step: Turn | null): ErrorCode => turn(actor, step) ?? "FORBIDDEN";

/** 할 수 없으면 이유 코드. 상태가 맞는지는 전환 표(machine.ts)가 먼저 본다. */
export function can(actor: Actor, action: Action | "view_account", f: Facts): ErrorCode | null {
  const isAuthor = actor.id === f.authorId;
  const has = (cap: Parameters<Actor["caps"]["has"]>[0]) => actor.caps.has(cap);
  const only = (ok: boolean) => (ok ? null : "FORBIDDEN");

  switch (action) {
    case "edit":
    case "attach":
    case "detach":
      return only(isAuthor);
    case "set_vat_deductibility":
      return only(isAuthor || f.manages);
    case "submit":
      return only(isAuthor && has("expense.create"));
    case "view_account":
      // 계좌 번호 전체. 결재만 하는 사람과 열람자는 가린 번호만 본다.
      return only(
        isAuthor || has("expense.view_account") || (f.payStep?.actorId === actor.id && has("pay")),
      );
    case "delete":
      // 결재 줄과 기록은 지우지 않으므로, 낸 적 있는 초안은 남는다.
      return only(isAuthor) ?? (f.round > 0 ? "HAS_HISTORY" : null);
    case "withdraw":
      return only(isAuthor) ?? (f.anyApprovalRecord ? "ALREADY_APPROVED" : null);
    case "approve":
      return f.mayApprove ? null : refusal(actor, f.current);
    case "reject":
      return f.mayReject ? null : refusal(actor, f.current);
    case "send_back":
      return f.maySendBack ? null : refusal(actor, f.payStep);
    case "reassign":
      return only(f.manages && f.current !== null);
    case "pay":
      return f.mayPay ? null : refusal(actor, f.payStep);
    case "cancel_approval":
      // 지급까지 갔던 회차는 결재를 거꾸로 풀지 않고 send_back 으로 새 회차를 연다.
      return only(f.mayCancelApproval);
    case "cancel_payment":
      return only(f.mayCancelPayment);
    default: {
      const unknown: never = action;
      return unknown;
    }
  }
}

/** 그 회차의 계좌를 볼 때의 사실. 지급 담당이라서 보는 것은 이번 회차뿐이다(설정 §3-5). */
export const factsForRound = (f: Facts, round: number): Facts =>
  round === f.round ? f : { ...f, payStep: null };

/**
 * 증빙 파일 하나를 볼 수 있는가(지출 §4-4). 작성자는 모든 파일, 그 밖에는 볼 수 있는 회차에 든 파일.
 * 계좌 증빙은 그 가운데 계좌를 볼 수 있는 회차가 있어야 읽는다. 상세 목록과 내려받기가 함께 쓴다.
 */
export function fileAccess(
  actor: Actor,
  facts: Facts,
  view: { rounds: readonly number[] },
  file: { isAccountDoc: boolean },
  sentRounds: readonly number[],
) {
  const isAuthor = actor.id === facts.authorId;
  const rounds = sentRounds.filter((r) => view.rounds.includes(r));
  const readable =
    !file.isAccountDoc ||
    isAuthor ||
    rounds.some((r) => !can(actor, "view_account", factsForRound(facts, r)));
  return { visible: isAuthor || rounds.length > 0, readable };
}

// 보는 범위(지출 §4-4)의 유일한 자리. 목록·상세(404)·계좌·증빙·행동 전 조회가 함께 쓴다.

/** 지금 고치는 내용(아직 안 낸 수정)까지 보는가. 그 밖에는 볼 수 있는 회차의 제출본만 본다. */
export const seesCurrent = (actor: Actor, authorId: number): boolean =>
  actor.id === authorId || actor.caps.has("expense.manage");

/**
 * 볼 수 있는 회차: expense_rounds 줄의 조건. 참여한 회차는 그 회차의 지금 담당자와,
 * 담당을 넘겨준 사람이다(넘긴 기록의 from).
 */
export function visibleRounds(actor: Actor): SQL {
  if (actor.caps.has("expense.view_all") || actor.caps.has("expense.manage")) return sql`true`;
  return sql`(exists (select 1 from ${expenses}
      where ${expenses.id} = ${expenseRounds.expenseId} and ${expenses.authorId} = ${actor.id})
    or exists (select 1 from ${approvalSteps}
      where ${approvalSteps.expenseId} = ${expenseRounds.expenseId}
        and ${approvalSteps.round} = ${expenseRounds.round}
        and (${approvalSteps.actorId} = ${actor.id}
          or exists (select 1 from ${approvalEvents}
            where ${approvalEvents.stepId} = ${approvalSteps.id}
              and ${approvalEvents.fromActorId} = ${actor.id}))))`;
}

/** 지출결의를 볼 수 있는가. 한 번도 안 낸 초안은 작성자와 expense.manage 만 본다. */
export function visibleTo(actor: Actor): SQL | undefined {
  if (actor.caps.has("expense.manage")) return undefined;
  return or(
    eq(expenses.authorId, actor.id),
    sql`exists (select 1 from ${expenseRounds}
      where ${expenseRounds.expenseId} = ${expenses.id} and ${visibleRounds(actor)})`,
  );
}

const [SUBMITTED, APPROVED] = IN_FLIGHT;

/** 지금 차례(expenses.current_seq)의 단계가 내 것이고 rule 도 참인 건. */
const myStep = (actor: Actor, rule: SQL): SQL => sql`exists (
    select 1 from ${approvalSteps}
    join ${expenseRounds} on ${stepRound}
    where ${approvalSteps.expenseId} = ${expenses.id} and ${approvalSteps.round} = ${expenses.round}
      and ${approvalSteps.seq} = ${expenses.currentSeq} and ${approvalSteps.actorId} = ${actor.id}
      and ${rule})`;

/** 결재함: 지금 내 차례이고 지금도 처리할 수 있는 건. can() 의 "approve" 와 같은 규칙을 쓴다. */
export const inboxFor = (actor: Actor): SQL =>
  sql`${eq(expenses.status, SUBMITTED)} and ${myStep(
    actor,
    stepQualified(approvalSteps, expenseRounds, expenses, actor.id),
  )}`;

/** 승인은 끝났고 내가 작성자에게 돌려보낼 수 있는 지급 단계. can() 의 "send_back" 과 같은 SQL 함수. */
export const sendBackFor = (actor: Actor): SQL =>
  sql`${eq(expenses.status, APPROVED)} and ${myStep(
    actor,
    sql`may_decide(${approvalSteps.id}, ${actor.id}::int, 'sent_back')`,
  )}`;

/** 지급 대상: 승인됐고 내가 지급할 수 있는 것. can() 의 "pay" 와 같은 SQL 함수. */
export const payQueueFor = (actor: Actor): SQL =>
  sql`${eq(expenses.status, APPROVED)}
    and may_pay(${expenses.id}, ${expenses.round}, ${actor.id}::int)`;

/** 내가 취소할 수 있는 지급 줄. can() 의 "cancel_payment" 와 같은 SQL 함수. */
export const cancellableBy = (actor: Actor): SQL =>
  sql`may_cancel_payment(${payments.expenseId}, ${payments.paidBy}, ${actor.id}::int)`;
