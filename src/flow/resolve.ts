/** 결재 순서를 사람으로 풀기(설정 §5-4·§7). 후보는 qualify 의 SQL 조각으로만 찾는다. */
import { and, asc, eq, inArray, notExists, sql, type SQL } from "drizzle-orm";
import type { Tx } from "../../db/client";
import {
  approvalEvents,
  approvalSteps,
  expenseRounds,
  expenses,
  teams,
  users,
} from "../../db/schema";
import { capabilitiesOf, findActiveUser, userIdsWhere } from "./access";
import { IN_FLIGHT } from "./machine";
import { jsonb, qualifiesForSource, selfSwitchOn, stepQualified, stepSourceHolds } from "./qualify";
import { currentRound, stepRound } from "./rounds";
import { loadRoutes } from "./routes";
import type { AssigneeKind, RouteDef, SourceKind, StepDef } from "./route-types";

export type ResolvedStep = {
  seq: number;
  isPay: boolean;
  source: SourceKind;
  sourceTeamId: number | null;
  sourceRoleId: number | null;
  sourceUserId: number | null;
  actorId: number;
};

export type BlockReason =
  | "TEAM_LEAD_MISSING"
  | "ROLE_EMPTY"
  | "PERSON_INACTIVE"
  | "NO_BACKUP"
  | "NO_PAYER";

export type Resolution =
  | { ok: true; steps: ResolvedStep[]; self: { approve: boolean; pay: boolean } }
  | { ok: false; reason: BlockReason; routeName: string; seq: number | null };

export type Author = { id: number; teamId: number };

const EMPTY: Record<AssigneeKind, BlockReason> = {
  team_lead: "TEAM_LEAD_MISSING",
  role: "ROLE_EMPTY",
  person: "PERSON_INACTIVE",
};

export async function readSelfHandling(tx: Tx): Promise<boolean> {
  const [row] = await tx.execute<{ on: boolean }>(sql`select ${selfSwitchOn} as on`);
  return row?.on === true;
}

type Source = Omit<ResolvedStep, "seq" | "isPay" | "actorId">;

const sourceOf = (kind: SourceKind, ref: Partial<Source> = {}): Source => ({
  source: kind,
  sourceTeamId: null,
  sourceRoleId: null,
  sourceUserId: null,
  ...ref,
});

/** 그 단계 설정이 가리키는 출처. */
const stepSource = (step: StepDef, teamId: number): Source =>
  sourceOf(step.kind, {
    ...(step.kind === "team_lead" && { sourceTeamId: teamId }),
    sourceRoleId: step.roleId,
    sourceUserId: step.userId,
  });

const candidates = (tx: Tx, source: Source, isPay: boolean): Promise<number[]> =>
  userIdsWhere(
    tx,
    qualifiesForSource(sql`${users.id}`, {
      kind: source.source,
      teamId: source.sourceTeamId,
      roleId: source.sourceRoleId,
      userId: source.sourceUserId,
      isPay,
    }),
  );

/** 작성자 아닌 사람 중 id 가장 작은 사람. */
const firstOther = (ids: readonly number[], authorId: number) => ids.find((id) => id !== authorId);

type Picked = Source & { isPay: boolean; actorId: number };
/** 승인 또는 지급 한쪽을 푼 결과. */
type Part =
  | { ok: true; steps: Picked[]; self: boolean }
  | { ok: false; reason: BlockReason; seq: number | null };

async function resolveApprovals(
  tx: Tx,
  route: RouteDef,
  author: Author,
  selfHandling: boolean,
): Promise<Part> {
  const steps: Picked[] = [];
  const push = (source: Source, actorId: number) => steps.push({ isPay: false, ...source, actorId });

  for (const step of route.steps.filter((s) => !s.isPay)) {
    const source = stepSource(step, author.teamId);
    const found = await candidates(tx, source, false);
    // 설정 오류는 본인 처리로 덮지 않는다(설정 §7 ② 2).
    if (found.length === 0) return { ok: false, reason: EMPTY[step.kind], seq: step.seq };
    const actor = firstOther(found, author.id);
    if (actor !== undefined) push(source, actor);
  }
  if (steps.length > 0) return { ok: true, steps, self: false };

  const backup = firstOther(await candidates(tx, sourceOf("backup"), false), author.id);
  if (backup !== undefined) push(sourceOf("backup"), backup);
  else if (selfHandling) push(sourceOf("self"), author.id);
  else return { ok: false, reason: "NO_BACKUP", seq: null };
  return { ok: true, steps, self: backup === undefined };
}

async function resolvePay(
  tx: Tx,
  route: RouteDef,
  author: Author,
  selfHandling: boolean,
): Promise<Part> {
  const payStep = route.steps.find((s) => s.isPay);
  if (!payStep) return { ok: false, reason: "NO_PAYER", seq: null };
  const done = (source: Source, actorId: number, self = false): Part => ({
    ok: true,
    steps: [{ isPay: true, ...source, actorId }],
    self,
  });

  let source = stepSource(payStep, author.teamId);
  let payer = firstOther(await candidates(tx, source, true), author.id);
  if (payer === undefined) {
    source = sourceOf("pay_fallback");
    payer = firstOther(await candidates(tx, source, true), author.id);
  }
  if (payer !== undefined) return done(source, payer);
  const authorPays = (await capabilitiesOf(tx, author.id)).has("pay");
  if (!selfHandling || !authorPays) return { ok: false, reason: "NO_PAYER", seq: payStep.seq };
  return done(sourceOf("self"), author.id, true);
}

export async function resolveRoute(
  tx: Tx,
  route: RouteDef,
  author: Author,
  selfHandling: boolean,
): Promise<Resolution> {
  const blocked = ({ reason, seq }: { reason: BlockReason; seq: number | null }): Resolution => ({
    ok: false,
    reason,
    routeName: route.name,
    seq,
  });
  const approvals = await resolveApprovals(tx, route, author, selfHandling);
  if (!approvals.ok) return blocked(approvals);
  const pay = await resolvePay(tx, route, author, selfHandling);
  if (!pay.ok) return blocked(pay);
  return {
    ok: true,
    steps: [...approvals.steps, ...pay.steps].map((step, i) => ({ seq: i + 1, ...step })),
    self: { approve: approvals.self, pay: pay.self },
  };
}

/** 자기 건을 본인 처리하게 되는 쪽. 한쪽이 막혀 있어도 다른 쪽은 따로 센다(설정 §3-4 ④). */
async function selfKinds(tx: Tx, route: RouteDef, author: Author, selfHandling: boolean) {
  const approvals = await resolveApprovals(tx, route, author, selfHandling);
  const pay = await resolvePay(tx, route, author, selfHandling);
  return [
    ...(approvals.ok && approvals.self ? ["approve" as const] : []),
    ...(pay.ok && pay.self ? ["pay" as const] : []),
  ];
}

/** 진행 중 회차에서 아직 처리하지 않은 단계와, 지금 담당자가 처리할 수 있는지. */
export function pendingSteps(tx: Tx, where?: SQL) {
  const approved = tx
    .select({ one: sql`1` })
    .from(approvalEvents)
    .where(and(eq(approvalEvents.stepId, approvalSteps.id), eq(approvalEvents.kind, "approved")));
  return tx
    .select({
      stepId: approvalSteps.id,
      expenseId: expenses.id,
      seq: approvalSteps.seq,
      actorId: sql<number>`${approvalSteps.actorId}`.mapWith(Number),
      actorActive: users.active,
      qualified: stepQualified(
        approvalSteps,
        expenseRounds,
        expenses,
        sql`${approvalSteps.actorId}`,
      ),
      snapshot: expenseRounds.routeSnapshot,
    })
    .from(approvalSteps)
    .innerJoin(expenses, eq(expenses.id, approvalSteps.expenseId))
    .innerJoin(expenseRounds, stepRound)
    .innerJoin(users, eq(users.id, approvalSteps.actorId))
    .where(
      and(
        inArray(expenses.status, [...IN_FLIGHT]),
        eq(approvalSteps.round, expenses.round),
        notExists(approved),
        where,
      ),
    )
    .orderBy(asc(expenses.id), asc(approvalSteps.seq));
}

/** 그 사람 팀의 건이 고를 수 있는 순서인가(팀 조건). */
export const routeOpenTo = (route: RouteDef, teamId: number) =>
  route.teamIds.length === 0 || route.teamIds.includes(teamId);

/**
 * 그 사람의 승인 자격 집합(설정 §3-4). 두 사람 규칙은 변경 전·후의 이 집합을 비교한다.
 * - `<순서>:<버전>:<번호>:<팀|*>` 그 출처에 설 수 있음
 * - `self:<순서>:<버전>:approve|pay` 자기 건을 본인 처리하게 됨
 * - `step:<id>` 진행 중 건의 자기 단계를 지금 처리할 수 있음
 */
export async function eligibleStepsOf(tx: Tx, actorId: number): Promise<Set<string>> {
  const found = new Set<string>();
  const live = await loadRoutes(tx, "expense");
  const inFlight = await tx
    .select({ snapshot: expenseRounds.routeSnapshot })
    .from(expenses)
    .innerJoin(expenseRounds, currentRound)
    .where(inArray(expenses.status, [...IN_FLIGHT]));
  const snapshots = inFlight.map((r) => r.snapshot);

  const actor = sql`${actorId}::int`;
  const rows = await tx.execute<{ key: string }>(sql`
    select concat_ws(':', r.route ->> 'id', r.route ->> 'version', s.step ->> 'seq',
      coalesce(el_t.id::text, '*')) as key
    from jsonb_array_elements(${jsonb([...live, ...snapshots])}) r(route)
    cross join lateral jsonb_array_elements(r.route -> 'steps') s(step)
    left join ${teams} el_t on s.step ->> 'kind' = 'team_lead'
    where ${stepSourceHolds(actor, sql`s.step`, sql`el_t.id`)}`);
  for (const row of rows) found.add(row.key);

  const me = await findActiveUser(tx, actorId);
  if (me) {
    const selfHandling = await readSelfHandling(tx);
    for (const route of live.filter((r) => routeOpenTo(r, me.teamId))) {
      for (const kind of await selfKinds(tx, route, me, selfHandling)) {
        found.add(`self:${route.id}:${route.version}:${kind}`);
      }
    }
  }

  for (const step of await pendingSteps(tx, eq(approvalSteps.actorId, actorId))) {
    if (step.qualified) found.add(`step:${step.stepId}`);
  }
  return found;
}
