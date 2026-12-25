/**
 * 결재 자격(설정 §5-5)을 질의에서 부르는 얇은 감싸개. 정의는 0001_guards 의 SQL 함수이고,
 * 결재선 풀기·행동 때 확인·막힌 곳·두 사람 규칙·담당 바꾸기 트리거가 함께 쓴다. TS 에서 다시 판정하지 않는다.
 */
import { sql, type SQL } from "drizzle-orm";
import type { approvalSteps, expenseRounds, expenses } from "../../db/schema";
import { holdsCap } from "./access";
import type { RouteDef, SourceKind } from "./route-types";

type Id = SQL | number | null;

export type SourceRef = {
  kind: SourceKind;
  teamId: Id;
  roleId: Id;
  userId: Id;
  isPay: boolean;
};

/** 그 출처의 단계를 지금 맡을 수 있는가. 「작성자 아님」은 부르는 쪽 조건. */
export function qualifiesForSource(userId: SQL, src: SourceRef): SQL<boolean> {
  const holds = sql`source_holds(${userId}, ${src.kind}::source_kind, ${src.teamId}::int,
    ${src.roleId}::int, ${src.userId}::int)`;
  return src.isPay
    ? sql<boolean>`(${holds} and ${holdsCap(userId, "pay")})`
    : sql<boolean>`${holds}`;
}

/** jsonb 로 된 단계 하나(StepDef 모양)의 출처 자격. 팀장은 teamId 의 팀장. */
export const stepSourceHolds = (userId: SQL, step: SQL, teamId: SQL | number): SQL<boolean> =>
  sql<boolean>`step_source_holds(${userId}, ${step}, ${teamId}::int)`;

export const jsonb = (value: unknown) => sql`${JSON.stringify(value)}::text::jsonb`;

/** 회차에 박힌 근거: 제출 당시 팀과 결재 순서 사본. */
export type Round = { teamId: SQL | number; snapshot: SQL | RouteDef };

/** 작성자 말고 그 일을 맡을 수 있는 사람의 id 집합(설정 §5-5 「맡을 다른 사람」). */
export function othersFor(kind: "approve" | "pay", authorId: SQL | number, round: Round): SQL {
  const doc = "steps" in round.snapshot ? jsonb(round.snapshot) : round.snapshot;
  return sql`select others_for(${kind}, ${authorId}::int, ${round.teamId}::int, ${doc})`;
}

/** 본인 처리 스위치. */
export const selfSwitchOn = sql<boolean>`self_switch_on()`;

/** 그 사람이 지금 그 단계를 처리할 수 있는가. 「지금 차례·actor = 나」는 부르는 쪽. */
export function stepQualified(
  // 회차·지출결의는 함수가 단계에서 찾는다. 부르는 쪽 모양은 그대로 둔다.
  ...[step, , , userId]: [
    step: typeof approvalSteps,
    submitted: typeof expenseRounds,
    e: typeof expenses,
    userId: SQL | number,
  ]
): SQL<boolean> {
  return sql<boolean>`step_qualified(${step.id}, ${userId}::int)`;
}

/** 지금 넘겨받는다면 처리할 수 있는가. 담당 바꾸기 트리거와 같은 호출이다. */
export const receiverQualified = (stepId: SQL | number, userId: SQL | number): SQL<boolean> =>
  sql<boolean>`step_qualified(${stepId}, ${userId}::int, true)`;
