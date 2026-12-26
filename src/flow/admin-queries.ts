/** 설정 화면이 읽는 것. 쓰기는 admin.ts 한 길이다. */
import { asc, eq, isNull } from "drizzle-orm";
import type { Tx } from "../../db/client";
import { roles, teams, userRoles, users } from "../../db/schema";
import { heldCapabilitiesByUser, type Actor } from "./access";
import { companySetting } from "./admin-apply";
import { canSetPasswordOf, canViewAdmin, type Capability } from "./capabilities";
import { AppError } from "./errors";

/** 설정 메뉴에 무엇이 보이는가. 모두 거짓이면 설정 화면은 404 다. */
export function adminNav({ caps }: Actor) {
  return {
    people: caps.has("settings.people") || caps.has("settings.roles"),
    teams: caps.has("settings.people"),
    blocked: canViewAdmin(caps),
  };
}

export async function listPeople(tx: Tx, actor: Actor) {
  if (!adminNav(actor).people) throw new AppError("FORBIDDEN");
  const rows = await tx
    .select({
      id: users.id,
      name: users.name,
      teamId: users.teamId,
      teamName: teams.name,
      active: users.active,
      version: users.version,
      loginId: users.loginId,
    })
    .from(users)
    .innerJoin(teams, eq(teams.id, users.teamId))
    .orderBy(asc(users.id));
  const held = await tx
    .select({ userId: userRoles.userId, roleId: userRoles.roleId, roleName: roles.name })
    .from(userRoles)
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .orderBy(asc(userRoles.roleId));
  const caps = await heldCapabilitiesByUser(tx);
  return rows.map((row) => {
    const mine = held.filter((h) => h.userId === row.id);
    const target = caps.get(row.id) ?? new Set<Capability>();
    return {
      ...row,
      roleIds: mine.map((h) => h.roleId),
      roleNames: mine.map((h) => h.roleName),
      /** 이 사람의 아이디·비밀번호를 내가 정할 수 있는가. */
      canSetPassword: canSetPasswordOf(actor.caps, target, actor.id === row.id),
    };
  });
}

export const teamNames = (tx: Tx) =>
  tx.select({ id: teams.id, name: teams.name }).from(teams).orderBy(asc(teams.id));

/** 「사람」 화면 한 번에 필요한 것. */
export async function peopleScreen(tx: Tx, actor: Actor) {
  const people = await listPeople(tx, actor);
  const teamRows = await teamNames(tx);
  const roleRows = await tx
    .select({ id: roles.id, name: roles.name })
    .from(roles)
    .where(isNull(roles.archivedAt))
    .orderBy(asc(roles.id));
  const fallback = await companySetting(tx, "default_role_id");
  return {
    people,
    teams: teamRows,
    roles: roleRows,
    defaultRoleIds: roleRows.filter((r) => r.id === fallback?.value).map((r) => r.id),
    can: {
      people: actor.caps.has("settings.people"),
      roles: actor.caps.has("settings.roles"),
    },
  };
}

export type PeopleScreen = Awaited<ReturnType<typeof peopleScreen>>;
export type Person = PeopleScreen["people"][number];

/** 이름을 붙이거나 고를 때 쓰는 모든 사람. */
export const everyone = (tx: Tx) =>
  tx
    .select({ id: users.id, name: users.name, active: users.active, teamId: users.teamId })
    .from(users)
    .orderBy(asc(users.id));

/** 「팀·팀장」 화면 한 번에 필요한 것. 팀장은 활성인 사람 중에서 고른다. */
export async function teamsScreen(tx: Tx, actor: Actor) {
  if (!adminNav(actor).teams) throw new AppError("FORBIDDEN");
  const people = await everyone(tx);
  const rows = await tx
    .select({
      id: teams.id,
      name: teams.name,
      leadUserId: teams.leadUserId,
      version: teams.version,
    })
    .from(teams)
    .orderBy(asc(teams.id));
  return {
    teams: rows.map((team) => ({
      ...team,
      leadName: people.find((p) => p.id === team.leadUserId)?.name ?? null,
      members: people.filter((p) => p.teamId === team.id).length,
    })),
    people: people.map(({ id, name, active }) => ({ id, name, active })),
  };
}

export type TeamsScreen = Awaited<ReturnType<typeof teamsScreen>>;
export type Team = TeamsScreen["teams"][number];
