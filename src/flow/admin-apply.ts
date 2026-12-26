/** 관리자 설정 표 쓰기. 설정 표를 고치는 코드는 admin*.ts 에만 있다(설정 §8). */
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "../../db/client";
import {
  approvalSteps,
  expenseRounds,
  roleCapabilities,
  roles,
  routeTeams,
  sessions,
  settings,
  teams,
  userRoles,
  users,
} from "../../db/schema";
import { findActiveUser } from "./access";
import type { Capability } from "./capabilities";
import { AppError } from "./errors";
import { loginIdInput } from "./password";
import { inSavepoint } from "./savepoint";

/** 그 능력이 아무에게도 없다고 치고 run 을 돌린다. 남는 것은 없다. */
export const withoutCapability = <T>(tx: Tx, cap: Capability, run: (sp: Tx) => Promise<T>) =>
  inSavepoint(tx, async (sp) => {
    await sp.delete(roleCapabilities).where(eq(roleCapabilities.capability, cap));
    return run(sp);
  });

const id = z.number().int().min(1).max(2_147_483_647);
const version = z.number().int().min(0).max(2_147_483_647);
export const nameInput = z
  .string()
  .trim()
  .min(1, "이름을 적어 주세요.")
  .max(50, "이름은 50자까지예요.");
const roleIds = z.array(id).transform((ids) => [...new Set(ids)].sort((a, b) => a - b));
const target = { id, version };

/** 변경 종류별 모양. 키는 `kind` 와 `op`·`key` 를 이은 것. */
const SCHEMAS = {
  "user:create": z.object({
    kind: z.literal("user"),
    op: z.literal("create"),
    name: nameInput,
    teamId: id,
    roleIds,
    loginId: loginIdInput.optional(),
  }),
  "user:update": z.object({
    kind: z.literal("user"),
    op: z.literal("update"),
    ...target,
    name: nameInput.optional(),
    teamId: id.optional(),
    active: z.boolean().optional(),
    /** null 은 아이디를 지움(로그인 못 함). */
    loginId: loginIdInput.nullable().optional(),
    /** 프로필과 역할을 한 번에 저장·기록·되돌리기 위한 칸. 있으면 settings.roles 도 필요하다. */
    roleIds: roleIds.optional(),
  }),
  grant: z.object({ kind: z.literal("grant"), userId: id, version, roleIds }),
  "team:create": z.object({
    kind: z.literal("team"),
    op: z.literal("create"),
    name: nameInput,
    leadUserId: id.nullable(),
  }),
  "team:update": z.object({
    kind: z.literal("team"),
    op: z.literal("update"),
    ...target,
    name: nameInput.optional(),
    leadUserId: id.nullable().optional(),
  }),
  "team:delete": z.object({ kind: z.literal("team"), op: z.literal("delete"), ...target }),
  "company:self_handling": z.object({
    kind: z.literal("company"),
    key: z.literal("self_handling"),
    version,
    value: z.object({ enabled: z.boolean() }),
  }),
  "company:company_name": z.object({
    kind: z.literal("company"),
    key: z.literal("company_name"),
    version,
    value: nameInput,
  }),
};

export type AdminChange = z.output<(typeof SCHEMAS)[keyof typeof SCHEMAS]>;

const invalid = (message: string) => new AppError("INVALID_INPUT", message);

export function parseChange(change: AdminChange): AdminChange {
  const tag = change.kind === "company" ? change.key : "op" in change ? change.op : null;
  const key = tag === null ? change.kind : `${change.kind}:${tag}`;
  const schema = Object.hasOwn(SCHEMAS, key) ? SCHEMAS[key as keyof typeof SCHEMAS] : undefined;
  if (!schema) throw invalid("kind");
  const parsed = schema.safeParse(change);
  if (!parsed.success) {
    const [issue] = parsed.error.issues;
    const field = String(issue!.path[0]);
    // 이름·아이디는 고치는 방법을 적은 문장을 그대로 보인다.
    throw invalid(field === "name" || field === "loginId" ? issue!.message : field);
  }
  return parsed.data;
}

const sameVersion = (row: { version: number }, expected: number) => {
  if (row.version !== expected) throw new AppError("CONFLICT");
};

async function findUser(tx: Tx, userId: number) {
  const [row] = await tx.select().from(users).where(eq(users.id, userId));
  if (!row) throw invalid("id");
  return row;
}

async function findTeam(tx: Tx, teamId: number) {
  const [row] = await tx.select().from(teams).where(eq(teams.id, teamId));
  if (!row) throw invalid("teamId");
  return row;
}

export async function companySetting(tx: Tx, key: string) {
  const [row] = await tx.select().from(settings).where(eq(settings.key, key));
  return row;
}

const rolesOf = async (tx: Tx, userId: number) =>
  (
    await tx
      .select({ roleId: userRoles.roleId })
      .from(userRoles)
      .where(eq(userRoles.userId, userId))
      .orderBy(userRoles.roleId)
  ).map((r) => r.roleId);

async function setRoles(tx: Tx, userId: number, ids: number[]) {
  const live = ids.length
    ? await tx
        .select({ id: roles.id })
        .from(roles)
        .where(and(inArray(roles.id, ids), isNull(roles.archivedAt)))
    : [];
  if (live.length !== ids.length) throw invalid("roleIds");
  await tx.delete(userRoles).where(eq(userRoles.userId, userId));
  if (ids.length) await tx.insert(userRoles).values(ids.map((roleId) => ({ userId, roleId })));
}

async function checkTeamName(tx: Tx, teamName: string, selfId: number | null) {
  const [taken] = await tx
    .select({ id: teams.id })
    .from(teams)
    .where(
      and(eq(teams.name, teamName), selfId === null ? undefined : ne(teams.id, selfId)),
    );
  if (taken) throw invalid("같은 이름의 팀이 있어요.");
}

/** lockAdmin 뒤라 그 사이에 같은 아이디가 생기지 않는다. */
export async function checkLoginId(tx: Tx, loginId: string | null | undefined, selfId: number | null) {
  if (!loginId) return;
  const [taken] = await tx
    .select({ id: users.id })
    .from(users)
    .where(
      and(eq(users.loginId, loginId), selfId === null ? undefined : ne(users.id, selfId)),
    );
  if (taken) throw invalid("같은 아이디를 쓰는 사람이 있어요.");
}

async function checkLead(tx: Tx, userId: number | null | undefined) {
  if (userId === null || userId === undefined) return;
  if (!(await findActiveUser(tx, userId))) throw invalid("leadUserId");
}

const userView = (row: typeof users.$inferSelect) => ({
  id: row.id,
  name: row.name,
  teamId: row.teamId,
  active: row.active,
  loginId: row.loginId,
  version: row.version,
});
const teamView = (row: typeof teams.$inferSelect) => ({
  id: row.id,
  name: row.name,
  leadUserId: row.leadUserId,
  version: row.version,
});

export type Applied = { target: string; before: unknown; after: unknown };

const endSessions = (tx: Tx, userId: number) =>
  tx.delete(sessions).where(eq(sessions.userId, userId));

/** 새 비밀번호를 넣고 잠금을 풀고 세션을 끊는다. 그런 사람이 없으면 거짓. */
export async function writePassword(tx: Tx, userId: number, passwordHash: string) {
  const changed = await tx
    .update(users)
    .set({ passwordHash, failedLogins: 0, lockedUntil: null })
    .where(eq(users.id, userId))
    .returning({ id: users.id });
  await endSessions(tx, userId);
  return changed.length > 0;
}

async function applyUser(tx: Tx, change: AdminChange & { kind: "user" }): Promise<Applied> {
  if (change.op === "create") {
    await findTeam(tx, change.teamId);
    await checkLoginId(tx, change.loginId, null);
    const [row] = await tx
      .insert(users)
      .values({ name: change.name, teamId: change.teamId, loginId: change.loginId })
      .returning();
    await setRoles(tx, row!.id, change.roleIds);
    const after = { ...userView(row!), roleIds: change.roleIds };
    return { target: `user:${row!.id}`, before: null, after };
  }
  const row = await findUser(tx, change.id);
  sameVersion(row, change.version);
  if (change.teamId !== undefined) await findTeam(tx, change.teamId);
  await checkLoginId(tx, change.loginId, row.id);
  const roleChange =
    change.roleIds === undefined
      ? null
      : { before: await rolesOf(tx, row.id), after: change.roleIds };
  if (roleChange) await setRoles(tx, row.id, roleChange.after);
  const [next] = await tx
    .update(users)
    .set({
      name: change.name,
      teamId: change.teamId,
      active: change.active,
      loginId: change.loginId,
      version: row.version + 1,
    })
    .where(eq(users.id, row.id))
    .returning();
  // 로그인할 수 없게 된 사람은 같은 트랜잭션에서 끊는다.
  if (!next!.active || next!.loginId === null) await endSessions(tx, row.id);
  return {
    target: `user:${row.id}`,
    before: { ...userView(row), ...(roleChange && { roleIds: roleChange.before }) },
    after: { ...userView(next!), ...(roleChange && { roleIds: roleChange.after }) },
  };
}

async function applyGrant(tx: Tx, change: AdminChange & { kind: "grant" }): Promise<Applied> {
  const row = await findUser(tx, change.userId);
  sameVersion(row, change.version);
  const before = { id: row.id, roleIds: await rolesOf(tx, row.id), version: row.version };
  await setRoles(tx, row.id, change.roleIds);
  await tx.update(users).set({ version: row.version + 1 }).where(eq(users.id, row.id));
  const after = { id: row.id, roleIds: change.roleIds, version: row.version + 1 };
  return { target: `user:${row.id}`, before, after };
}

/** 사람·결재 순서·지난 지출결의가 가리키는 팀은 지우지 않는다. */
async function checkTeamUnused(tx: Tx, teamId: number) {
  const uses = [
    [users, users.teamId, "사람이 있는 팀은 지울 수 없어요."],
    [routeTeams, routeTeams.targetId, "이 팀을 조건으로 쓰는 결재 순서가 있어요."],
    [expenseRounds, expenseRounds.teamId, "지난 지출결의에 남은 팀은 지울 수 없어요."],
    [approvalSteps, approvalSteps.sourceTeamId, "지난 지출결의에 남은 팀은 지울 수 없어요."],
  ] as const;
  for (const [table, column, message] of uses) {
    const [used] = await tx.select({ column }).from(table).where(eq(column, teamId)).limit(1);
    if (used) throw invalid(message);
  }
}

async function applyTeam(tx: Tx, change: AdminChange & { kind: "team" }): Promise<Applied> {
  if (change.op === "create") {
    await checkTeamName(tx, change.name, null);
    await checkLead(tx, change.leadUserId);
    const [row] = await tx
      .insert(teams)
      .values({ name: change.name, leadUserId: change.leadUserId })
      .returning();
    return { target: `team:${row!.id}`, before: null, after: teamView(row!) };
  }
  const row = await findTeam(tx, change.id);
  sameVersion(row, change.version);
  const target = `team:${row.id}`;
  if (change.op === "delete") {
    await checkTeamUnused(tx, row.id);
    await tx.delete(teams).where(eq(teams.id, row.id));
    return { target, before: teamView(row), after: null };
  }
  if (change.name !== undefined) await checkTeamName(tx, change.name, row.id);
  await checkLead(tx, change.leadUserId);
  const [next] = await tx
    .update(teams)
    .set({ name: change.name, leadUserId: change.leadUserId, version: row.version + 1 })
    .where(eq(teams.id, row.id))
    .returning();
  return { target, before: teamView(row), after: teamView(next!) };
}

/** 줄이 없는 설정의 version 은 0. */
async function applyCompany(tx: Tx, change: AdminChange & { kind: "company" }): Promise<Applied> {
  const row = await companySetting(tx, change.key);
  const current = row ? row.version : 0;
  sameVersion({ version: current }, change.version);
  const next = { value: change.value, version: current + 1 };
  await tx
    .insert(settings)
    .values({ key: change.key, ...next })
    .onConflictDoUpdate({ target: settings.key, set: next });
  return {
    target: `company:${change.key}`,
    before: row ? { value: row.value, version: row.version } : null,
    after: next,
  };
}

export function applyChange(tx: Tx, change: AdminChange): Promise<Applied> {
  switch (change.kind) {
    case "user":
      return applyUser(tx, change);
    case "grant":
      return applyGrant(tx, change);
    case "team":
      return applyTeam(tx, change);
    case "company":
      return applyCompany(tx, change);
  }
}

/** 이 변경이 고치는 대상의 지금 version. 승인 요청이 낡았는지 이것으로 본다. */
export async function versionsOf(tx: Tx, change: AdminChange): Promise<Record<string, number>> {
  if (change.kind === "company") {
    const row = await companySetting(tx, change.key);
    return { [`company:${change.key}`]: row ? row.version : 0 };
  }
  if (change.kind === "grant" || (change.kind === "user" && change.op === "update")) {
    const userId = change.kind === "grant" ? change.userId : change.id;
    return { [`user:${userId}`]: (await findUser(tx, userId)).version };
  }
  if (change.kind === "team" && change.op !== "create") {
    const [row] = await tx.select().from(teams).where(eq(teams.id, change.id));
    return row ? { [`team:${change.id}`]: row.version } : {};
  }
  return {};
}
