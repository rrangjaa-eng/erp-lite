import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  adminEvents,
  approvalEvents,
  approvalRoutes,
  approvalSteps,
  expenseCategories,
  expenseRoundFiles,
  expenseRounds,
  roles,
  routeSteps,
  taxKinds,
  teams,
} from "../../db/schema";
import { MAX_WON } from "../../src/limits";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { draft } from "../helpers/flow";
import { evidenceFiles } from "../../db/schema";

const clock = fixedClock("2026-12-24T03:00:00Z");

let t: Awaited<ReturnType<typeof openTestDb>>;
let u: Awaited<ReturnType<typeof t.reset>>;

beforeAll(async () => {
  t = await openTestDb();
});
afterAll(() => t.sql.end());
beforeEach(async () => {
  u = await t.reset();
});

/** drizzle 은 DB 오류를 감싸므로 원인에서 제약 이름·메시지를 꺼낸다. */
const violates = async (query: PromiseLike<unknown>, constraint: string) => {
  await expect(query).rejects.toMatchObject({ cause: { constraint_name: constraint } });
};
const refused = async (query: PromiseLike<unknown>, message: string) => {
  await expect(query).rejects.toMatchObject({
    cause: { message: expect.stringContaining(message) },
  });
};

type Route = typeof approvalRoutes.$inferInsert;
const route = (over: Partial<Route> = {}): Route => ({
  documentType: "expense",
  name: "순서",
  priority: 1,
  ...over,
});
const addRoute = async (over: Partial<Route> = {}) => {
  const [row] = await t.db.insert(approvalRoutes).values(route(over)).returning();
  return row!.id;
};

describe("덧붙이기만 하는 표", () => {
  it("admin_events 는 고치거나 지울 수 없다", async () => {
    await t.db
      .insert(adminEvents)
      .values({ at: clock.now(), kind: "setup", target: "company" });
    await refused(t.db.update(adminEvents).set({ reason: "x" }), "append-only");
    await refused(t.db.delete(adminEvents), "append-only");
  });

  it("approval_events·expense_rounds·approval_steps·expense_round_files 도", async () => {
    const e = await draft(t.db, u.member, clock);
    const [file] = await t.db
      .insert(evidenceFiles)
      .values({
        expenseId: e.id,
        fileName: "a.pdf",
        mime: "application/pdf",
        sizeBytes: 1,
        sha256: "x",
        storageKey: "k",
        uploadedBy: u.member.id,
        uploadedAt: clock.now(),
      })
      .returning();
    await e.run(u.member, "submit");
    await e.run(u.lead, "approve");
    expect(await t.db.select().from(expenseRoundFiles)).toEqual([
      { expenseId: e.id, round: 1, fileId: file!.id },
    ]);
    for (const table of [approvalEvents, expenseRounds, approvalSteps, expenseRoundFiles]) {
      await refused(t.db.delete(table), "append-only");
    }
    await refused(t.db.update(approvalEvents).set({ comment: "x" }), "append-only");
    await refused(t.db.update(expenseRounds).set({ title: "x" }), "append-only");
    await refused(t.db.update(approvalSteps).set({ actorId: u.admin.id }), "append-only");
    await refused(t.db.update(expenseRoundFiles).set({ round: 2 }), "append-only");
  });
});

describe("세금 종류", () => {
  it("방식은 만든 뒤 바꿀 수 없고 이름은 바꿀 수 있다", async () => {
    await t.clear();
    await t.db.insert(taxKinds).values({ name: "부가세", method: "vat_added" });
    await refused(t.db.update(taxKinds).set({ method: "none" }), "tax method is fixed");
    await t.db.update(taxKinds).set({ name: "부가세 10%" });
    await t.db.update(taxKinds).set({ method: "vat_added" });
  });
});

describe("결재 순서", () => {
  it("기본 결재 순서는 문서 종류마다 하나", async () => {
    await t.clear();
    const first = await addRoute({ priority: null });
    await violates(addRoute({ priority: null }), "approval_routes_one_default");
    await t.db
      .update(approvalRoutes)
      .set({ archivedAt: clock.now() })
      .where(sql`id = ${first}`);
    await addRoute({ priority: null });
  });

  it("우선순위는 겹칠 수 없다", async () => {
    await addRoute({ priority: 2 });
    await violates(addRoute({ priority: 2 }), "approval_routes_priority");
  });

  it("보관한 순서의 우선순위는 다시 쓸 수 있다", async () => {
    await addRoute({ priority: 2, archivedAt: clock.now() });
    await addRoute({ priority: 2, archivedAt: clock.now() });
    await addRoute({ priority: 2 });
    await violates(addRoute({ priority: 2 }), "approval_routes_priority");
  });

  it("기본 순서는 금액 조건을 가질 수 없다", async () => {
    await violates(
      addRoute({ priority: null, minSupplyKrw: 1 }),
      "approval_routes_default_unconditional",
    );
  });

  it.each([
    [0, 1],
    [null, MAX_WON],
    [MAX_WON - 1, null],
  ])("공급가 구간 (%s, %s) 은 된다", async (min, max) => {
    await addRoute({ minSupplyKrw: min, maxSupplyKrw: max });
  });

  it.each([
    [-1, null],
    [5, 5],
    [6, 5],
    [null, 0],
    [null, MAX_WON + 1],
    [MAX_WON, null],
  ])("공급가 구간 (%s, %s) 은 거부", async (min, max) => {
    await violates(
      addRoute({ minSupplyKrw: min, maxSupplyKrw: max }),
      "approval_routes_supply_range",
    );
  });

  it("단계 담당 종류와 칸 짝", async () => {
    const routeId = await addRoute();
    const [role] = await t.db.insert(roles).values({ name: "결재" }).returning();
    const step = (over: Omit<typeof routeSteps.$inferInsert, "routeId" | "seq" | "isPay">) =>
      t.db.insert(routeSteps).values({ routeId, seq: 1, isPay: false, ...over });
    const pair = "route_steps_assignee_pair";
    await violates(step({ assigneeKind: "role" }), pair);
    await violates(step({ assigneeKind: "person", userId: u.lead.id, roleId: role!.id }), pair);
    await violates(step({ assigneeKind: "team_lead", userId: u.lead.id }), pair);
    await step({ assigneeKind: "role", roleId: role!.id });
  });

  it("지급 단계는 순서마다 하나", async () => {
    const routeId = await addRoute();
    const pay = (seq: number) =>
      t.db
        .insert(routeSteps)
        .values({ routeId, seq, isPay: true, assigneeKind: "person", userId: u.officer.id });
    await pay(1);
    await violates(pay(2), "route_steps_one_pay");
  });
});

describe("이름은 겹칠 수 없다", () => {
  it.each([
    ["팀", () => t.db.insert(teams).values({ name: "겹침" }), "teams_name_unique"],
    ["역할", () => t.db.insert(roles).values({ name: "겹침" }), "roles_name_unique"],
    ["비목", () => t.db.insert(expenseCategories).values({ name: "겹침" }), "expense_categories_name_unique"],
    [
      "세금 종류",
      () => t.db.insert(taxKinds).values({ name: "겹침", method: "none" }),
      "tax_kinds_name_unique",
    ],
  ])("%s 이름", async (_, insert, constraint) => {
    await insert();
    await violates(insert(), constraint);
  });
});
