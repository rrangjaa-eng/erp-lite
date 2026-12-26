import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { adminChangeRequests, adminEvents, userRoles, users } from "../../db/schema";
import { loadActor } from "../../src/flow/access";
import { adminWrite, type AdminChange } from "../../src/flow/admin";
import { decideRequest } from "../../src/flow/admin-requests";
import { buildCompany, type Ids } from "../helpers/build-company";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";

const clock = fixedClock("2026-12-24T03:00:00Z");
const weekLater = fixedClock("2026-12-31T03:00:00.000Z");
const overWeek = fixedClock("2026-12-31T03:00:00.001Z");

let t: Awaited<ReturnType<typeof openTestDb>>;
let ids: Ids;
let requestId: number;

beforeAll(async () => {
  t = await openTestDb();
});
afterAll(() => t.sql.end());

const actor = (name: string) => loadActor(t.db, ids.user(name));
const rolesOf = async (name: string) =>
  (await t.db.select().from(userRoles).where(eq(userRoles.userId, ids.user(name))))
    .map((r) => r.roleId)
    .sort((a, b) => a - b);
const grant = (name: string, roleNames: string[], version = 1): AdminChange => ({
  kind: "grant",
  userId: ids.user(name),
  version,
  roleIds: roleNames.map((r) => ids.role(r)),
});
const request = async (name: string, change: AdminChange) => {
  const done = await adminWrite(t.db, await actor(name), change, clock);
  if (done.status !== "requested") throw new Error("요청이 아니라 저장됨");
  return done.requestId;
};
const decide = async (
  name: string,
  decision: "approve" | "reject",
  now = clock,
  id = requestId,
) => decideRequest(t.db, await actor(name), id, decision, now);
const stored = async () => {
  const [row] = await t.db
    .select()
    .from(adminChangeRequests)
    .where(eq(adminChangeRequests.id, requestId));
  return row!;
};
const requestCount = async () => (await t.db.select().from(adminChangeRequests)).length;

/** c2: F 가 자기에게 재무담당(pay)을 더해 달라고 요청한 상태. */
const wanted = ["직원", "관리자", "재무검토", "재무담당"];
let had: number[];
beforeEach(async () => {
  await t.clear();
  ids = await buildCompany(t.db, "c2");
  had = await rolesOf("F");
  requestId = await request("F", grant("F", wanted));
});

it("다른 관리자가 승인하면 저장되고 요청은 approved", async () => {
  expect(await decide("인사팀장", "approve")).toEqual({ status: "approved" });
  expect(await rolesOf("F")).toEqual(wanted.map((r) => ids.role(r)).sort((a, b) => a - b));
  expect(await stored()).toMatchObject({
    status: "approved",
    decidedBy: ids.user("인사팀장"),
    decidedAt: clock.now(),
  });
  const events = await t.db.select().from(adminEvents).orderBy(adminEvents.id);
  expect(events.map((e) => [e.kind, e.actorId])).toEqual([
    ["request", ids.user("F")],
    ["grant", ids.user("인사팀장")],
    ["request_decision", ids.user("인사팀장")],
  ]);
});

it("요청자 본인은 승인도 거절도 못 한다", async () => {
  await expect(decide("F", "approve")).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(decide("F", "reject")).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect((await stored()).status).toBe("pending");
});

it("settings.roles 가 없으면 승인 못 함", async () => {
  await expect(decide("G", "approve")).rejects.toMatchObject({ code: "FORBIDDEN" });
});

it("거절하면 아무것도 안 바뀌고 rejected", async () => {
  expect(await decide("인사팀장", "reject")).toEqual({ status: "rejected" });
  expect(await rolesOf("F")).toEqual(had);
  expect((await stored()).status).toBe("rejected");
});

it("이미 정한 요청은 다시 못 정한다", async () => {
  await decide("인사팀장", "reject");
  await expect(decide("인사팀장", "approve")).rejects.toMatchObject({ code: "INVALID_STATE" });
  expect(await rolesOf("F")).toEqual(had);
});

it("없는 요청은 NOT_FOUND", async () => {
  await expect(decide("인사팀장", "approve", clock, 999)).rejects.toMatchObject({
    code: "NOT_FOUND",
  });
});

it("요청 뒤 대상이 바뀌면 승인 때 expired, 아무것도 안 바뀜", async () => {
  await t.db.update(users).set({ version: 2 }).where(eq(users.id, ids.user("F")));
  expect(await decide("인사팀장", "approve")).toEqual({ status: "expired" });
  expect(await rolesOf("F")).toEqual(had);
  expect((await stored()).status).toBe("expired");
});

it("딱 7일은 승인된다", async () => {
  expect(await decide("인사팀장", "approve", weekLater)).toEqual({ status: "approved" });
});

it("7일이 지나면 expired", async () => {
  expect(await decide("인사팀장", "approve", overWeek)).toEqual({ status: "expired" });
  expect(await rolesOf("F")).toEqual(had);
});

/** 저장된 요청 내용을 승인자(인사팀장)에게 pay 를 더하는 것으로 바꾼다. */
const growsApprover = () =>
  t.db
    .update(adminChangeRequests)
    .set({ change: grant("인사팀장", ["직원", "관리자", "재무담당"]), baseVersions: {} })
    .where(eq(adminChangeRequests.id, requestId));

it("승인자 자신의 권한이 늘면 승인 못 하고, pending 그대로 새 요청도 안 생김", async () => {
  await growsApprover();
  const before = await rolesOf("인사팀장");
  await expect(decide("인사팀장", "approve")).rejects.toMatchObject({ code: "FORBIDDEN" });
  expect(await rolesOf("인사팀장")).toEqual(before);
  expect((await stored()).status).toBe("pending");
  expect(await requestCount()).toBe(1);
});

it("요청자가 비활성이 되어 승인자만 남아도, 자기가 느는 승인은 못 한다", async () => {
  await t.db.update(users).set({ active: false }).where(eq(users.id, ids.user("F")));
  await growsApprover();
  await expect(decide("인사팀장", "approve")).rejects.toMatchObject({ code: "FORBIDDEN" });
});

it("혼자 남는 변경은 빠지는 사람 본인이 승인할 수 있다", async () => {
  await t.db.delete(adminChangeRequests);
  requestId = await request("F", {
    kind: "user",
    op: "update",
    id: ids.user("인사팀장"),
    version: 1,
    active: false,
  });
  expect(await decide("인사팀장", "approve")).toEqual({ status: "approved" });
  const [row] = await t.db.select().from(users).where(eq(users.id, ids.user("인사팀장")));
  expect(row!.active).toBe(false);
});

it("권한 없는 사람은 없는 요청도 FORBIDDEN", async () => {
  await expect(decide("G", "approve", clock, 999_999)).rejects.toMatchObject({ code: "FORBIDDEN" });
});
