/** 증명표 회사를 DB 에 넣는다. 이름은 시험 안에서만 쓴다. */
import { makeLoginable } from "./admin";
import { eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import {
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
import { STARTER } from "../../src/flow/starter";
import { COMPANIES, routeDefs, type Company, type CompanyKey } from "./companies";

type Lookup = (name: string) => number;

export type Ids = {
  user: Lookup;
  team: Lookup;
  role: Lookup;
  route: Lookup;
  taxKind: Lookup;
  category: Lookup;
};

const lookup = (rows: readonly { id: number; name: string }[]): Lookup => {
  const byName = new Map(rows.map((r) => [r.name, r.id]));
  return (name) => {
    const id = byName.get(name);
    if (id === undefined) throw new Error(`증명표에 없는 이름: ${name}`);
    return id;
  };
};

/** 빈 DB 에 넣는다. id 는 목록 순서(1부터)라 routesOf 의 id 와 같다. */
export const buildCompany = (db: Db, key: CompanyKey): Promise<Ids> =>
  buildFrom(db, COMPANIES[key]);

export async function buildFrom(db: Db, company: Company): Promise<Ids> {
  const teamRows = await db
    .insert(teams)
    .values(company.teams.map(({ name }) => ({ name })))
    .returning();
  const team = lookup(teamRows);
  const userRows = await db
    .insert(users)
    .values(
      company.people.map((p) => ({ name: p.name, teamId: team(p.team) })),
    )
    .returning();
  await makeLoginable(db);
  const user = lookup(userRows);
  for (const t of company.teams) {
    if (t.lead === null) continue;
    await db
      .update(teams)
      .set({ leadUserId: user(t.lead) })
      .where(eq(teams.id, team(t.name)));
  }

  const roleRows = await db
    .insert(roles)
    .values(company.roles.map(({ name }) => ({ name })))
    .returning();
  const role = lookup(roleRows);
  await db
    .insert(roleCapabilities)
    .values(
      company.roles.flatMap((r) =>
        r.caps.map((capability) => ({ roleId: role(r.name), capability })),
      ),
    );
  await db
    .insert(userRoles)
    .values(
      company.people.flatMap((p) =>
        p.roles.map((name) => ({ userId: user(p.name), roleId: role(name) })),
      ),
    );

  const categoryRows = await db
    .insert(expenseCategories)
    .values(company.categories.map((name) => ({ name })))
    .returning();
  const kindRows = await db
    .insert(taxKinds)
    .values(company.taxKinds.map(({ name, method }) => ({ name, method })))
    .returning();
  await db.insert(taxKindVersions).values(
    company.taxKinds.map((kind, i) => ({
      kindId: kindRows[i]!.id,
      validFrom: STARTER.validFrom,
      params: kind.params,
    })),
  );

  const defs = routeDefs(company);
  const routeRows = await db
    .insert(approvalRoutes)
    .values(
      defs.map((r) => ({
        documentType: "expense" as const,
        name: r.name,
        priority: r.priority,
        minSupplyKrw: r.minSupply,
        maxSupplyKrw: r.maxSupply,
      })),
    )
    .returning();
  await db.insert(routeSteps).values(
    defs.flatMap((r) =>
      r.steps.map((s) => ({
        routeId: r.id,
        seq: s.seq,
        isPay: s.isPay,
        assigneeKind: s.kind,
        roleId: s.roleId,
        userId: s.userId,
      })),
    ),
  );

  const values = {
    company_name: "예시 회사",
    ...(company.selfHandling && { self_handling: { enabled: true } }),
  };
  await db
    .insert(settings)
    .values(Object.entries(values).map(([k, value]) => ({ key: k, value })));

  return {
    user,
    team,
    role,
    route: lookup(routeRows),
    taxKind: lookup(kindRows),
    category: lookup(categoryRows),
  };
}
