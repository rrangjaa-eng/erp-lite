import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  approvalRoutes,
  expenseCategories,
  roles,
  routeCategories,
  routeSteps,
  routeTaxKinds,
  routeTeams,
  taxKinds,
  teams,
  users,
} from "../../db/schema";
import { loadRoutes } from "../../src/flow/routes";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";

const clock = fixedClock("2026-12-24T03:00:00Z");

let t: Awaited<ReturnType<typeof openTestDb>>;
let teamId: number;
let leadId: number;

beforeAll(async () => {
  t = await openTestDb();
});
afterAll(() => t.sql.end());
beforeEach(async () => {
  await t.clear();
  const [team] = await t.db.insert(teams).values({ name: "전체" }).returning();
  const [lead] = await t.db.insert(users).values({ name: "K", teamId: team!.id }).returning();
  [teamId, leadId] = [team!.id, lead!.id];
});

describe("loadRoutes", () => {
  it("보관 안 된 순서를 조건·단계와 함께 읽는다", async () => {
    const [role] = await t.db.insert(roles).values({ name: "지급" }).returning();
    const [kind] = await t.db.insert(taxKinds).values({ name: "없음", method: "none" }).returning();
    const [category] = await t.db.insert(expenseCategories).values({ name: "일반" }).returning();
    const expense = { documentType: "expense" } as const;
    const [big, basic] = await t.db
      .insert(approvalRoutes)
      .values([
        { ...expense, name: "큰 건", priority: 1, minSupplyKrw: 10, maxSupplyKrw: 20 },
        { ...expense, name: "기본" },
        { ...expense, name: "옛 것", priority: 2, archivedAt: clock.now() },
      ])
      .returning();
    const routeId = big!.id;
    await t.db.insert(routeTeams).values({ routeId, targetId: teamId });
    await t.db.insert(routeTaxKinds).values({ routeId, targetId: kind!.id });
    await t.db.insert(routeCategories).values({ routeId, targetId: category!.id });
    await t.db.insert(routeSteps).values([
      { routeId, seq: 2, isPay: true, assigneeKind: "role", roleId: role!.id },
      { routeId, seq: 1, isPay: false, assigneeKind: "person", userId: leadId },
      { routeId: basic!.id, seq: 1, isPay: false, assigneeKind: "team_lead" },
    ]);

    const loaded = await t.db.transaction((tx) => loadRoutes(tx, "expense"));

    const none = { roleId: null, userId: null };
    const common = { version: 1, archived: false };
    expect(loaded).toEqual([
      {
        ...common,
        id: routeId,
        name: "큰 건",
        priority: 1,
        teamIds: [teamId],
        minSupply: 10,
        maxSupply: 20,
        taxKindIds: [kind!.id],
        categoryIds: [category!.id],
        steps: [
          { ...none, seq: 1, isPay: false, kind: "person", userId: leadId },
          { ...none, seq: 2, isPay: true, kind: "role", roleId: role!.id },
        ],
      },
      {
        ...common,
        id: basic!.id,
        name: "기본",
        priority: null,
        teamIds: [],
        minSupply: null,
        maxSupply: null,
        taxKindIds: [],
        categoryIds: [],
        steps: [{ ...none, seq: 1, isPay: false, kind: "team_lead" }],
      },
    ]);
  });
});
