/**
 * 관리자 쓰기의 한 길(설정 §3-3·§3-4·§8): 잠금 → 능력 → 쓰기(version) → 마지막 열쇠 →
 * 두 사람 규칙 → 기록. 모두 한 트랜잭션.
 */
import { and, eq, ne, sql } from "drizzle-orm";
import type { Db, Tx } from "../../db/client";
import { adminChangeRequests, adminEvents, teams, users } from "../../db/schema";
import type { Clock } from "../time";
import {
  capabilitiesByUser,
  capabilitiesOf,
  heldCapabilitiesByUser,
  holdsCap,
  loginableKeyHolders,
  userIdsWhere,
  type Actor,
} from "./access";
import {
  applyChange,
  companySetting,
  writePassword,
  parseChange,
  versionsOf,
  type AdminChange,
} from "./admin-apply";
import { stuckSteps, submittability, type Blocked, type SelfHandled } from "./blocked";
import { canSetPasswordOf, SENSITIVE, type Capability } from "./capabilities";
import { AppError } from "./errors";
import { lockAdmin } from "./lock";
import { hashPassword, passwordInput } from "./password";
import { eligibleStepsOf } from "./resolve";
import { inSavepoint } from "./savepoint";

export type { AdminChange } from "./admin-apply";

type CapChange = { userId: number; caps: Capability[] };

export type AdminPreview = {
  gains: CapChange[];
  losses: CapChange[];
  cannotSubmit: Blocked[];
  stepsToReassign: { expenseId: number; seq: number }[];
  teamLeadEmptied: { teamId: number; members: number }[];
  /** 이 변경으로 새로 본인 처리로 가는 사람. 순서가 여럿이면 합친다. */
  selfHandled: { userId: number; approve: boolean; pay: boolean }[];
  selfGrowth: boolean;
  /** 저장 대신 다른 관리자의 승인을 받아야 한다. */
  needsApproval: boolean;
  lastKeyLost: boolean;
};

export type AdminResult =
  | { status: "saved"; eventId: number; alone: boolean; target: string }
  | { status: "requested"; requestId: number };

async function requiredCaps(tx: Tx, change: AdminChange): Promise<Capability[]> {
  if (change.kind === "grant" || change.kind === "company") return ["settings.roles"];
  if (change.kind === "user" && change.op === "create") {
    const fallback = await companySetting(tx, "default_role_id");
    const plain = change.roleIds.length === 1 && change.roleIds[0] === fallback?.value;
    return plain ? ["settings.people"] : ["settings.people", "settings.roles"];
  }
  if (change.kind === "user" && change.op === "update" && change.roleIds !== undefined) {
    return ["settings.people", "settings.roles"];
  }
  return ["settings.people"];
}

/** 남의 로그인 정보(아이디·비밀번호)를 바꾸는 것은 그 사람이 되는 길이다. */
async function requireLoginAccess(
  tx: Tx,
  actorId: number,
  caps: ReadonlySet<Capability>,
  userId: number,
) {
  const target = (await heldCapabilitiesByUser(tx)).get(userId) ?? new Set<Capability>();
  if (!canSetPasswordOf(caps, target, actorId === userId)) throw new AppError("FORBIDDEN");
}

/** 되돌리기처럼 같은 아이디를 다시 적는 것은 바꾸는 것이 아니다. */
async function changesLoginId(tx: Tx, change: AdminChange) {
  if (change.kind !== "user" || change.op !== "update" || change.loginId === undefined) return false;
  const [row] = await tx.select().from(users).where(eq(users.id, change.id));
  return row !== undefined && row.loginId !== change.loginId;
}

/** 들고 온 능력이 아니라 잠금 뒤의 지금 능력으로 판정한다. */
async function prepare(tx: Tx, actorId: number, input: AdminChange): Promise<AdminChange> {
  const change = parseChange(input);
  const caps = await capabilitiesOf(tx, actorId);
  for (const cap of await requiredCaps(tx, change)) {
    if (!caps.has(cap)) throw new AppError("FORBIDDEN");
  }
  if (change.kind === "user" && change.op === "update" && (await changesLoginId(tx, change))) {
    await requireLoginAccess(tx, actorId, caps, change.id);
  }
  return change;
}

const activeLeads = (tx: Tx) =>
  tx
    .select({ teamId: teams.id })
    .from(teams)
    .innerJoin(users, and(eq(users.id, teams.leadUserId), eq(users.active, true)));

async function snapshot(tx: Tx, actorId: number) {
  return {
    caps: await capabilitiesByUser(tx),
    eligible: await eligibleStepsOf(tx, actorId),
    otherRoleHolders: (
      await userIdsWhere(
        tx,
        and(holdsCap(sql`${users.id}`, "settings.roles"), ne(users.id, actorId)),
      )
    ).length,
    stuck: await stuckSteps(tx),
    ...(await submittability(tx)),
    leads: (await activeLeads(tx)).map((t) => t.teamId),
  };
}

/** a 에는 있고 b 에는 없는 능력, 사람별. */
const capDiff = (a: Map<number, Set<Capability>>, b: Map<number, Set<Capability>>): CapChange[] =>
  [...a].flatMap(([userId, caps]) => {
    const extra = [...caps].filter((c) => !b.get(userId)?.has(c));
    return extra.length > 0 ? [{ userId, caps: extra }] : [];
  });

/** 앞에는 없던 본인 처리, 사람별. */
function newSelfHandled(before: SelfHandled[], after: SelfHandled[]) {
  const had = new Set(before.map((s) => `${s.userId}:${s.routeId}`));
  const found = new Map<number, AdminPreview["selfHandled"][number]>();
  for (const { userId, routeId, approve, pay } of after) {
    if (had.has(`${userId}:${routeId}`)) continue;
    const mine = found.get(userId);
    found.set(userId, {
      userId,
      approve: approve || mine?.approve === true,
      pay: pay || mine?.pay === true,
    });
  }
  return [...found.values()];
}

/** 변경을 써 보고 앞뒤를 비교한다. 남길지는 부르는 쪽 savepoint 가 정한다. */
async function evaluate(tx: Tx, actorId: number, change: AdminChange) {
  const before = await snapshot(tx, actorId);
  const applied = await applyChange(tx, change);
  const after = await snapshot(tx, actorId);

  const gains = capDiff(after.caps, before.caps);
  // 설정 §3-4: 민감 능력 증가 ∨ 승인 자격 증가 ∨ 나 말고 역할 관리자를 0명으로 만듦.
  const growth =
    gains.some((g) => g.userId === actorId && g.caps.some((c) => SENSITIVE.has(c))) ||
    [...after.eligible].some((x) => !before.eligible.has(x)) ||
    (before.otherRoleHolders > 0 && after.otherRoleHolders === 0);

  const stuckBefore = new Set(before.stuck.map((s) => `${s.expenseId}:${s.seq}`));
  const blockedBefore = new Set(before.blocked.map((b) => `${b.userId}:${b.routeId}`));
  const teamLeadEmptied = [];
  for (const teamId of before.leads.filter((id) => !after.leads.includes(id))) {
    const members = await userIdsWhere(
      tx,
      and(eq(users.teamId, teamId), eq(users.active, true)),
    );
    teamLeadEmptied.push({ teamId, members: members.length });
  }
  const preview: AdminPreview = {
    gains,
    losses: capDiff(before.caps, after.caps),
    cannotSubmit: after.blocked.filter((b) => !blockedBefore.has(`${b.userId}:${b.routeId}`)),
    stepsToReassign: after.stuck
      .filter((s) => !stuckBefore.has(`${s.expenseId}:${s.seq}`))
      .map(({ expenseId, seq }) => ({ expenseId, seq })),
    teamLeadEmptied,
    selfHandled: newSelfHandled(before.selfHandled, after.selfHandled),
    selfGrowth: growth,
    needsApproval: growth && before.otherRoleHolders > 0,
    lastKeyLost: (await loginableKeyHolders(tx)).length === 0,
  };
  return { applied, preview, othersBefore: before.otherRoleHolders };
}

/**
 * 트랜잭션 안의 본체. approving 은 남의 요청을 승인하는 길이다:
 * 승인자 자신이 늘어나는 변경은 요청을 또 만들지 않고 거부한다.
 */
export async function runAdminChange(
  tx: Tx,
  actorId: number,
  input: AdminChange,
  now: Clock,
  { reason, approving = false }: { reason?: string; approving?: boolean } = {},
): Promise<AdminResult> {
  await lockAdmin(tx);
  const change = await prepare(tx, actorId, input);
  const needsApproval = (growth: boolean, others: number) => growth && (approving || others > 0);
  const { applied, preview, othersBefore } = await inSavepoint(
    tx,
    (sp) => evaluate(sp, actorId, change),
    (o) => !o.preview.lastKeyLost && !needsApproval(o.preview.selfGrowth, o.othersBefore),
  );
  if (preview.lastKeyLost) throw new AppError("LAST_KEY");

  const event = { at: now.now(), actorId, target: applied.target, impact: preview, reason };
  if (needsApproval(preview.selfGrowth, othersBefore)) {
    if (approving) throw new AppError("FORBIDDEN");
    const [request] = await tx
      .insert(adminChangeRequests)
      .values({
        requestedBy: actorId,
        change,
        baseVersions: await versionsOf(tx, change),
        status: "pending",
        reason,
        createdAt: now.now(),
      })
      .returning();
    // 새로 만들 대상은 되돌렸으므로 아직 없다.
    await tx.insert(adminEvents).values({
      ...event,
      kind: "request",
      target: `request:${request!.id}`,
      after: change,
    });
    return { status: "requested", requestId: request!.id };
  }

  // 여기 온 증가는 승인해 줄 다른 사람이 없는 경우뿐이다.
  const alone = preview.selfGrowth;
  const [saved] = await tx
    .insert(adminEvents)
    .values({ ...event, kind: change.kind, before: applied.before, after: applied.after, alone })
    .returning();
  return { status: "saved", eventId: saved!.id, alone, target: applied.target };
}

export function adminWrite(
  db: Db,
  actor: Actor,
  change: AdminChange,
  now: Clock,
  reason?: string,
): Promise<AdminResult> {
  return db.transaction((tx) => runAdminChange(tx, actor.id, change, now, { reason }));
}

/** 저장과 같은 길로 써 보고 늘 되돌린다. */
export function previewAdminChange(
  db: Db,
  actor: Actor,
  input: AdminChange,
): Promise<AdminPreview> {
  return db.transaction(async (tx) => {
    await lockAdmin(tx);
    const change = await prepare(tx, actor.id, input);
    const { preview } = await inSavepoint(tx, (sp) => evaluate(sp, actor.id, change));
    return preview;
  });
}

/**
 * 관리자가 정해 주는 비밀번호. 기록에는 누가 누구의 것을 정했는지만 남긴다.
 * 잠금을 풀고 그 사람의 세션을 끊는다.
 */
export async function setPassword(
  db: Db,
  actor: Actor,
  { userId, password }: { userId: number; password: string },
  now: Clock,
): Promise<void> {
  const parsed = passwordInput.safeParse(password);
  if (!parsed.success) throw new AppError("INVALID_INPUT", parsed.error.issues[0]!.message);
  const passwordHash = await hashPassword(parsed.data);
  await db.transaction(async (tx) => {
    await lockAdmin(tx);
    await requireLoginAccess(tx, actor.id, await capabilitiesOf(tx, actor.id), userId);
    if (!(await writePassword(tx, userId, passwordHash))) {
      throw new AppError("INVALID_INPUT", "userId");
    }
    await tx
      .insert(adminEvents)
      .values({ at: now.now(), actorId: actor.id, kind: "password", target: `user:${userId}` });
  });
}

type Before = {
  id: number;
  name: string;
  teamId: number;
  active: boolean;
  roleIds: number[];
  loginId?: string | null;
  leadUserId: number | null;
  value: unknown;
};

/** 기록의 before 로 되돌리는 변경. version 은 그 기록 직후 값이라, 그 뒤 또 바뀌었으면 CONFLICT. */
function reverting(event: typeof adminEvents.$inferSelect): AdminChange {
  const before = event.before as Before | null;
  const after = event.after as (Before & { version: number }) | null;
  const nothing = () => new AppError("INVALID_STATE");
  if (event.kind === "grant" && before && after) {
    return { kind: "grant", userId: before.id, version: after.version, roleIds: before.roleIds };
  }
  if (event.kind === "user" && after) {
    const target = { kind: "user", op: "update", id: after.id, version: after.version } as const;
    // 사람은 지우지 않는다. 만든 것은 비활성으로 되돌린다.
    if (!before) return { ...target, active: false };
    const { name, teamId, active, roleIds, loginId } = before;
    return { ...target, name, teamId, active, roleIds, loginId };
  }
  if (event.kind === "team") {
    if (!before && after) {
      return { kind: "team", op: "delete", id: after.id, version: after.version };
    }
    if (before && !after) {
      return { kind: "team", op: "create", name: before.name, leadUserId: before.leadUserId };
    }
    if (before && after) {
      const { name, leadUserId } = before;
      const target = { id: after.id, version: after.version };
      return { kind: "team", op: "update", ...target, name, leadUserId };
    }
  }
  if (event.kind === "company" && after) {
    const version = after.version;
    if (event.target === "company:self_handling") {
      const value = before ? (before.value as { enabled: boolean }) : { enabled: false };
      return { kind: "company", key: "self_handling", version, value };
    }
    if (event.target === "company:company_name" && before) {
      return { kind: "company", key: "company_name", version, value: String(before.value) };
    }
  }
  throw nothing();
}

export async function revertAdminEvent(
  db: Db,
  actor: Actor,
  eventId: number,
  now: Clock,
): Promise<AdminResult> {
  const [event] = await db.select().from(adminEvents).where(eq(adminEvents.id, eventId));
  if (!event) throw new AppError("NOT_FOUND");
  return adminWrite(db, actor, reverting(event), now);
}
