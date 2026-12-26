import { and, asc, eq, isNotNull, sql, type SQL } from "drizzle-orm";
import type { Db, Tx } from "../../db/client";
import { roleCapabilities, teams, userRoles, users } from "../../db/schema";
import { KEY_CAPS, type Capability } from "./capabilities";
import { AppError } from "./errors";

export type Actor = { id: number; caps: ReadonlySet<Capability> };

/** 그 사람의 능력 하위 질의. 정의는 DB 함수 user_capabilities(0001_guards) 하나다. */
export function capsOfSql(userId: SQL | number): SQL {
  return sql`select cap_held.capability from user_capabilities(${userId}) cap_held`;
}

/** 활성이고 그 능력을 가졌는가. */
export function holdsCap(userId: SQL | number, cap: Capability): SQL<boolean> {
  return sql<boolean>`exists (select 1 from (${capsOfSql(userId)}) held where held.capability = ${cap})`;
}

export async function capabilitiesOf(tx: Db | Tx, userId: number): Promise<Set<Capability>> {
  const rows = await tx.execute<{ capability: Capability }>(capsOfSql(userId));
  return new Set(rows.map((r) => r.capability));
}

/** 모든 사람의 능력. 정의는 capsOfSql 그대로다. */
export async function capabilitiesByUser(tx: Db | Tx): Promise<Map<number, Set<Capability>>> {
  const rows = await tx.execute<{ id: number; capability: Capability | null }>(sql`
    select all_u.id, held.capability from ${users} all_u
    left join lateral (${capsOfSql(sql`all_u.id`)}) held on true`);
  const found = new Map<number, Set<Capability>>();
  for (const { id, capability } of rows) {
    const caps = found.get(id) ?? new Set<Capability>();
    if (capability) caps.add(capability);
    found.set(id, caps);
  }
  return found;
}

/**
 * 모든 사람이 가진 역할의 능력. 비활성이어도 센다: 되살리면 그대로 돌아오므로,
 * 그 사람의 로그인 정보를 누가 바꿀 수 있는지는 이것으로 본다.
 */
export async function heldCapabilitiesByUser(tx: Db | Tx): Promise<Map<number, Set<Capability>>> {
  const rows = await tx
    .select({ userId: userRoles.userId, capability: roleCapabilities.capability })
    .from(userRoles)
    .innerJoin(roleCapabilities, eq(roleCapabilities.roleId, userRoles.roleId));
  const found = new Map<number, Set<Capability>>();
  for (const { userId, capability } of rows) {
    found.set(userId, (found.get(userId) ?? new Set()).add(capability));
  }
  return found;
}

/** 그 사람의 이름과 소속 팀. 사람마다 팀은 늘 하나 있다. */
export async function userWithTeam(tx: Tx, userId: number) {
  const [row] = await tx
    .select({ userName: users.name, teamId: users.teamId, teamName: teams.name })
    .from(users)
    .innerJoin(teams, eq(teams.id, users.teamId))
    .where(eq(users.id, userId));
  return row!;
}

/** 활성 사용자. 없거나 비활성이면 undefined. */
export async function findActiveUser(db: Db | Tx, userId: number) {
  const [user] = await db
    .select({ id: users.id, teamId: users.teamId })
    .from(users)
    .where(and(eq(users.id, userId), eq(users.active, true)));
  return user;
}

export async function loadActor(db: Db | Tx, userId: number): Promise<Actor> {
  const user = await findActiveUser(db, userId);
  if (!user) throw new AppError("UNAUTHENTICATED");
  return { id: user.id, caps: await capabilitiesOf(db, user.id) };
}

/** 조건에 맞는 사람의 id, 작은 것부터. */
export async function userIdsWhere(tx: Tx, where: SQL | undefined): Promise<number[]> {
  const rows = await tx.select({ id: users.id }).from(users).where(where).orderBy(asc(users.id));
  return rows.map((r) => r.id);
}

/**
 * 역할과 사람을 둘 다 관리할 수 있는, 로그인할 수 있는 사람(설정 §3-3).
 * 「로그인할 수 있는」은 활성(능력 정의가 본다)이고 아이디와 비밀번호가 있는 것이다.
 */
export function loginableKeyHolders(tx: Tx): Promise<number[]> {
  return userIdsWhere(
    tx,
    and(
      isNotNull(users.loginId),
      isNotNull(users.passwordHash),
      ...KEY_CAPS.map((cap) => holdsCap(sql`${users.id}`, cap)),
    ),
  );
}
