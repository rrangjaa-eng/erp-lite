/** 결재 순서를 사람으로 풀기(설정 §5-4·§7). 후보는 qualify 의 SQL 조각으로만 찾는다. */
import { sql } from "drizzle-orm";
import type { Tx } from "../../db/client";
import { users } from "../../db/schema";
import { capabilitiesOf, userIdsWhere } from "./access";
import { qualifiesForSource, selfSwitchOn } from "./qualify";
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

export async function resolveRoute(
  tx: Tx,
  route: RouteDef,
  author: Author,
  selfHandling: boolean,
): Promise<Resolution> {
  const steps: ResolvedStep[] = [];
  const self = { approve: false, pay: false };
  const push = (isPay: boolean, source: Source, actorId: number) =>
    steps.push({ seq: steps.length + 1, isPay, ...source, actorId });
  const blocked = (reason: BlockReason, seq: number | null): Resolution => ({
    ok: false,
    reason,
    routeName: route.name,
    seq,
  });

  for (const step of route.steps.filter((s) => !s.isPay)) {
    const source = stepSource(step, author.teamId);
    const found = await candidates(tx, source, false);
    // 설정 오류는 본인 처리로 덮지 않는다(설정 §7 ② 2).
    if (found.length === 0) return blocked(EMPTY[step.kind], step.seq);
    const actor = firstOther(found, author.id);
    if (actor !== undefined) push(false, source, actor);
  }

  if (steps.length === 0) {
    const backup = firstOther(await candidates(tx, sourceOf("backup"), false), author.id);
    if (backup !== undefined) push(false, sourceOf("backup"), backup);
    else if (selfHandling) {
      self.approve = true;
      push(false, sourceOf("self"), author.id);
    } else return blocked("NO_BACKUP", null);
  }

  const payStep = route.steps.find((s) => s.isPay);
  if (!payStep) return blocked("NO_PAYER", null);
  let source = stepSource(payStep, author.teamId);
  let payer = firstOther(await candidates(tx, source, true), author.id);
  if (payer === undefined) {
    source = sourceOf("pay_fallback");
    payer = firstOther(await candidates(tx, source, true), author.id);
  }
  if (payer !== undefined) push(true, source, payer);
  else {
    const authorPays = (await capabilitiesOf(tx, author.id)).has("pay");
    if (!selfHandling || !authorPays) return blocked("NO_PAYER", payStep.seq);
    self.pay = true;
    push(true, sourceOf("self"), author.id);
  }

  return { ok: true, steps, self };
}
