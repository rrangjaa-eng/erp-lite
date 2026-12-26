/** 처음 설치와 잠김 복구(설정 §6). 서버의 비밀값(INSTALL_SECRET)을 아는 사람만 부른다. */
import { timingSafeEqual } from "node:crypto";
import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db, Tx } from "../../db/client";
import {
  adminEvents,
  approvalRoutes,
  expenseCategories,
  roleCapabilities,
  roles,
  routeSteps,
  settings,
  taxKinds,
  taxKindVersions,
  teams,
  userRoles,
  users,
} from "../../db/schema";
import type { Clock } from "../time";
import { lockAdmin } from "./lock";
import { checkLoginId, companySetting, nameInput, writePassword } from "./admin-apply";
import { CAPABILITY_KEYS, KEY_CAPS, type Capability } from "./capabilities";
import { AppError } from "./errors";
import { parseInput } from "./input";
import { hashPassword, loginIdInput, passwordInput } from "./password";
import { STARTER } from "./starter";

type Env = Readonly<Record<string, string | undefined>>;

/** 비밀값이 설정돼 있지 않으면 이 길은 없는 것이다. */
function checkSecret(env: Env, given: string) {
  if (!env.INSTALL_SECRET) throw new AppError("NOT_FOUND");
  const expected = Buffer.from(env.INSTALL_SECRET);
  const got = Buffer.from(given);
  // 길이가 달라도 같은 만큼 비교한다.
  const same = got.length === expected.length;
  if (!timingSafeEqual(expected, same ? got : expected) || !same) {
    throw new AppError("UNAUTHENTICATED");
  }
}

/** --trial 로 함께 만드는 시험용 사람. 첫 관리자와 같은 첫 비밀번호를 쓴다. */
const TRIAL = {
  staff: { name: "시험 직원", loginId: "trial-staff", role: STARTER.staffRole },
  lead: { name: "시험 팀장", loginId: "trial-lead", role: STARTER.staffRole },
  officer: { name: "시험 경영관리", loginId: "trial-finance", role: STARTER.officerRole },
} as const;

const setupInput = z
  .object({
    companyName: nameInput,
    teamName: nameInput,
    adminName: nameInput,
    adminLogin: loginIdInput,
    adminPassword: passwordInput,
    trial: z.boolean().optional(),
  })
  .refine(
    ({ trial, adminLogin }) => !trial || Object.values(TRIAL).every((p) => p.loginId !== adminLogin),
    { path: ["adminLogin"] },
  );
export type SetupInput = z.input<typeof setupInput>;

/** 역할과 그 능력을 넣고 id 를 돌려준다. */
async function addRole(tx: Tx, name: string, caps: readonly Capability[]) {
  const [role] = await tx.insert(roles).values({ name }).returning({ id: roles.id });
  await tx.insert(roleCapabilities).values(caps.map((capability) => ({ roleId: role!.id, capability })));
  return role!.id;
}

async function addTaxKinds(tx: Tx) {
  for (const { name, method, params } of STARTER.taxKinds) {
    const [kind] = await tx.insert(taxKinds).values({ name, method }).returning();
    await tx.insert(taxKindVersions).values({ kindId: kind!.id, validFrom: STARTER.validFrom, params });
  }
}

type NewStep = Pick<typeof routeSteps.$inferInsert, "isPay" | "assigneeKind" | "roleId">;

/** 지출 결재 순서 하나를 단계 차례대로 넣는다. 설치 틀과 개발용 시드가 부른다. */
export async function addExpenseRoute(
  tx: Tx,
  values: { name: string; priority?: number },
  steps: readonly NewStep[],
) {
  const [route] = await tx
    .insert(approvalRoutes)
    .values({ documentType: "expense", ...values })
    .returning();
  await tx.insert(routeSteps).values(steps.map((s, i) => ({ ...s, routeId: route!.id, seq: i + 1 })));
  return route!.id;
}

const addDefaultRoute = (tx: Tx, payRoleId: number) =>
  addExpenseRoute(tx, { name: STARTER.routeName }, [
    { isPay: false, assigneeKind: "team_lead" },
    { isPay: true, assigneeKind: "role", roleId: payRoleId },
  ]);

/** 비밀값 확인 없이 처음 틀을 넣는다. 설치와 개발용 시드만 부른다. */
export async function installUnchecked(tx: Tx, raw: SetupInput, now: Clock) {
  const input = parseInput(setupInput, raw);
  await lockAdmin(tx);
  if (await companySetting(tx, "installed_at")) throw new AppError("ALREADY_INSTALLED");

  const [team] = await tx.insert(teams).values({ name: input.teamName }).returning();
  const addPerson = async (name: string, loginId: string) => {
    const passwordHash = await hashPassword(input.adminPassword);
    const [person] = await tx
      .insert(users)
      .values({ name, loginId, passwordHash, teamId: team!.id })
      .returning();
    return person!;
  };
  const admin = await addPerson(input.adminName, input.adminLogin);
  let leadUserId = admin.id;

  const roleIds = new Map<string, number>();
  for (const { name, caps } of STARTER.roles) roleIds.set(name, await addRole(tx, name, caps));
  const idOf = (name: string) => roleIds.get(name)!;
  await tx.insert(userRoles).values({ userId: admin.id, roleId: idOf(STARTER.adminRole) });
  if (input.trial) {
    for (const { name, loginId, role } of Object.values(TRIAL)) {
      const person = await addPerson(name, loginId);
      await tx.insert(userRoles).values({ userId: person.id, roleId: idOf(role) });
      if (loginId === TRIAL.lead.loginId) leadUserId = person.id;
    }
  }
  await tx.update(teams).set({ leadUserId }).where(eq(teams.id, team!.id));

  await addDefaultRoute(tx, idOf(STARTER.officerRole));
  await addTaxKinds(tx);
  await tx.insert(expenseCategories).values({ name: STARTER.category });
  await tx.insert(settings).values([
    { key: "company_name", value: input.companyName },
    { key: "installed_at", value: now.now().toISOString() },
    { key: "self_handling", value: { enabled: false } },
    { key: "default_role_id", value: idOf(STARTER.staffRole) },
  ]);
  // 남길 칸만 고른다. 비밀번호는 기록에 남기지 않는다.
  const { companyName, teamName, adminName, adminLogin, trial } = input;
  await tx.insert(adminEvents).values({
    at: now.now(),
    kind: "setup",
    target: "company",
    after: { companyName, teamName, adminName, adminLogin, trial },
  });
  return { adminId: admin.id, teamId: team!.id, roleId: idOf };
}

export async function install(db: Db, raw: SetupInput & { secret: string }, env: Env, now: Clock) {
  checkSecret(env, raw.secret);
  return db.transaction((tx) => installUnchecked(tx, raw, now));
}

/** 역할과 사람을 둘 다 관리할 수 있는 역할. 없으면 「복구 관리자」를 만든다. */
async function keyRole(tx: Tx) {
  const keys = KEY_CAPS;
  const [found] = await tx
    .select({ id: roles.id })
    .from(roles)
    .innerJoin(roleCapabilities, eq(roleCapabilities.roleId, roles.id))
    .where(and(isNull(roles.archivedAt), inArray(roleCapabilities.capability, keys)))
    .groupBy(roles.id)
    .having(sql`count(*) = ${keys.length}`)
    .orderBy(asc(roles.id))
    .limit(1);
  return found ? found.id : addRole(tx, "복구 관리자", CAPABILITY_KEYS);
}

const recoverInput = z.object({
  userId: z.number().int().min(1).max(2_147_483_647),
  password: passwordInput,
  /** 아이디가 없는 사람에게만 준다. */
  loginId: loginIdInput.optional(),
});

/** 관리할 사람이 없어 잠겼을 때: 그 사람을 되살리고 열쇠 역할과 새 비밀번호를 준다. */
export async function recover(
  db: Db,
  { secret, ...raw }: { secret: string } & z.input<typeof recoverInput>,
  env: Env,
  now: Clock,
) {
  checkSecret(env, secret);
  const input = parseInput(recoverInput, raw);
  const { userId } = input;
  const passwordHash = await hashPassword(input.password);
  return db.transaction(async (tx) => {
    await lockAdmin(tx);
    const [user] = await tx.select().from(users).where(eq(users.id, userId));
    if (!user) throw new AppError("NOT_FOUND");
    // 있는 아이디는 바꾸지 않고, 없으면 받아야 로그인할 수 있게 된다.
    if ((user.loginId === null) !== (input.loginId !== undefined)) {
      throw new AppError("INVALID_INPUT", "loginId");
    }
    await checkLoginId(tx, input.loginId, userId);
    const loginId = user.loginId ?? input.loginId!;
    await tx
      .update(users)
      .set({ active: true, loginId, version: user.version + 1 })
      .where(eq(users.id, userId));
    await writePassword(tx, userId, passwordHash);
    const roleId = await keyRole(tx);
    await tx.insert(userRoles).values({ userId, roleId }).onConflictDoNothing();
    await tx.insert(adminEvents).values({
      at: now.now(),
      kind: "recover",
      target: `user:${userId}`,
      after: { roleId, loginId },
    });
    return { loginId };
  });
}
