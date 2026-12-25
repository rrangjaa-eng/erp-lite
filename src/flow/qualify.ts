/**
 * 결재 자격의 정본(설정 §5-5). 결재선 풀기·행동 때 확인·막힌 곳·두 사람 규칙이 이 조각만 쓴다.
 * TS 에서 다시 판정하지 않는다. 별칭(q_*·oth_*)은 바깥 질의의 같은 표를 가리지 않으려고 붙인다.
 */
import { sql, type SQL } from "drizzle-orm";
import {
  settings,
  teams,
  userRoles,
  users,
  type approvalSteps,
  type expenseRounds,
  type expenses,
} from "../../db/schema";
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

const isActive = (userId: SQL | number) =>
  sql<boolean>`exists (select 1 from ${users} q_u where q_u.id = ${userId} and q_u.active)`;

/** 담당 종류별 「지금 그 자리인가」. self 는 자리가 아니라 stepQualified 가 따로 본다. */
function sourceHolds(userId: SQL, src: Omit<SourceRef, "isPay">): SQL {
  switch (src.kind) {
    case "team_lead":
      return sql`(${isActive(userId)} and exists (select 1 from ${teams} q_t
        where q_t.id = ${src.teamId} and q_t.lead_user_id = ${userId}))`;
    case "role":
      return sql`(${isActive(userId)} and exists (select 1 from ${userRoles} q_ur
        where q_ur.user_id = ${userId} and q_ur.role_id = ${src.roleId}))`;
    case "person":
      return sql`(${isActive(userId)} and ${userId} = ${src.userId})`;
    case "backup":
      return holdsCap(userId, "expense.backup_approve");
    case "pay_fallback":
      return holdsCap(userId, "pay");
    case "self":
      return sql`false`;
  }
}

/** 그 출처의 단계를 지금 맡을 수 있는가. 「작성자 아님」은 부르는 쪽 조건. */
export function qualifiesForSource(userId: SQL, src: SourceRef): SQL<boolean> {
  const holds = sourceHolds(userId, src);
  return src.isPay
    ? sql<boolean>`(${holds} and ${holdsCap(userId, "pay")})`
    : sql<boolean>`${holds}`;
}

/** jsonb 로 된 단계 하나(StepDef 모양)의 출처 자격. 팀장은 teamId 의 팀장. */
export function stepSourceHolds(userId: SQL, step: SQL, teamId: SQL | number): SQL<boolean> {
  const ref = {
    teamId,
    roleId: sql`(${step} ->> 'roleId')::int`,
    userId: sql`(${step} ->> 'userId')::int`,
  };
  return sql<boolean>`case ${step} ->> 'kind'
    when 'team_lead' then ${sourceHolds(userId, { ...ref, kind: "team_lead" })}
    when 'role' then ${sourceHolds(userId, { ...ref, kind: "role" })}
    when 'person' then ${sourceHolds(userId, { ...ref, kind: "person" })}
    else false end`;
}

export const jsonb = (value: unknown) => sql`${JSON.stringify(value)}::text::jsonb`;

/** 회차에 박힌 근거: 제출 당시 팀과 결재 순서 사본. */
export type Round = { teamId: SQL | number; snapshot: SQL | RouteDef };

/**
 * 작성자 말고 그 일을 맡을 수 있는 사람의 id 집합(설정 §5-5 「맡을 다른 사람」).
 * 승인: 대체 승인자이거나 사본의 어느 승인 단계 출처 자격. 지급: pay 보유.
 */
export function othersFor(kind: "approve" | "pay", authorId: SQL | number, round: Round): SQL {
  const id = sql`oth_u.id`;
  const doc = "steps" in round.snapshot ? jsonb(round.snapshot) : round.snapshot;
  const who =
    kind === "pay"
      ? holdsCap(id, "pay")
      : sql`(${holdsCap(id, "expense.backup_approve")} or exists (
          select 1 from jsonb_array_elements((${doc}) -> 'steps') oth_s(step)
          where not (oth_s.step ->> 'isPay')::boolean
            and ${stepSourceHolds(id, sql`oth_s.step`, round.teamId)}))`;
  return sql`select oth_u.id from ${users} oth_u
    where oth_u.active and oth_u.id <> ${authorId} and ${who}`;
}

/** 본인 처리 스위치. 줄이 없으면 꺼짐. */
export const selfSwitchOn = sql<boolean>`coalesce((select sw.value ->> 'enabled' = 'true'
  from ${settings} sw where sw.key = 'self_handling'), false)`;

/** 그 사람이 지금 그 단계를 처리할 수 있는가(설정 §5-5 표). 「지금 차례·actor = 나」는 부르는 쪽. */
export function stepQualified(
  step: typeof approvalSteps,
  submitted: typeof expenseRounds,
  e: typeof expenses,
  userId: SQL | number,
): SQL<boolean> {
  const who = sql`${userId}`;
  const round: Round = {
    teamId: sql`${submitted.teamId}`,
    snapshot: sql`${submitted.routeSnapshot}`,
  };
  const others = (kind: "approve" | "pay") => othersFor(kind, sql`${e.authorId}`, round);
  const source = (kind: SourceKind) =>
    sourceHolds(who, {
      kind,
      teamId: sql`${step.sourceTeamId}`,
      roleId: sql`${step.sourceRoleId}`,
      userId: sql`${step.sourceUserId}`,
    });
  const payCap = sql`(not ${step.isPay} or ${holdsCap(who, "pay")})`;

  // 작성자 본인이 담당: 본인 처리로 낸 회차 ∧ 스위치 켜짐 ∧ 지금도 맡을 다른 사람 없음.
  const own = sql`(${submitted.selfHandling} and ${isActive(who)} and ${payCap}
    and ${selfSwitchOn}
    and case when ${step.isPay} then not exists (${others("pay")})
      else not exists (${others("approve")}) end)`;
  // 남이 담당: 본인 처리 단계를 넘겨받았으면 「맡을 다른 사람」, 아니면 원래 출처.
  const other = sql`(${isActive(who)} and ${payCap} and case ${step.sourceKind}
    when 'self' then case when ${step.isPay} then ${who} in (${others("pay")})
      else ${who} in (${others("approve")}) end
    when 'team_lead' then ${source("team_lead")}
    when 'role' then ${source("role")}
    when 'person' then ${source("person")}
    when 'backup' then ${source("backup")}
    when 'pay_fallback' then ${source("pay_fallback")}
    else false end)`;

  return sql<boolean>`coalesce(case when ${who} = ${e.authorId} then ${own} else ${other} end, false)`;
}
