import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approvalEvents, approvalSteps, settings, users } from "../../db/schema";
import type { Actor } from "../../src/flow/permissions";
import { getExpense, listExpenses, listInbox } from "../../src/flow/queries";
import { createExpense, transition } from "../../src/flow/transition";
import { won } from "../../src/money";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { draft, sample } from "../helpers/flow";

const clock = fixedClock("2026-12-24T03:00:00Z");

let t: Awaited<ReturnType<typeof openTestDb>>;
let other: Awaited<ReturnType<typeof openTestDb>>;
let u: Awaited<ReturnType<typeof t.reset>>;

beforeAll(async () => {
  t = await openTestDb();
  other = await openTestDb();
});
afterAll(async () => {
  await t.sql.end();
  await other.sql.end();
});
beforeEach(async () => {
  u = await t.reset();
});

const detail = (id: number, actor: Actor = u.admin) =>
  t.db.transaction((tx) => getExpense(tx, actor, id, clock));

const make = () => draft(t.db, u.member, clock);

async function approvedExpense() {
  const e = await make();
  await e.run(u.member, "submit");
  await e.run(u.lead, "approve");
  await e.run(u.officer, "approve");
  return e;
}

describe("한 바퀴", () => {
  it("작성 → 제출 → 팀장 → 경영관리 → 지급 → 지급 취소 → 다시 지급", async () => {
    const e = await make();
    await e.run(u.member, "submit");
    expect(await detail(e.id)).toMatchObject({
      status: "submitted",
      currentSeq: 1,
      round: 1,
      payerId: u.officer.id,
      previewWithholding: 33_000,
      previewPayable: 967_000,
    });
    await e.run(u.lead, "approve");
    expect(await detail(e.id)).toMatchObject({ status: "submitted", currentSeq: 2 });
    await e.run(u.officer, "approve");
    expect(await detail(e.id)).toMatchObject({ status: "approved", currentSeq: null });
    await e.run(u.officer, "pay");
    expect((await detail(e.id)).status).toBe("paid");
    await e.run(u.officer, "cancel_payment", { reason: "계좌 오류" });
    expect((await detail(e.id)).status).toBe("approved");
    await e.run(u.officer, "pay");

    const done = await detail(e.id);
    expect(done.status).toBe("paid");
    expect(done.payments).toHaveLength(2);
    expect(done.payments[0]).toMatchObject({ cancelReason: "계좌 오류", cancelledBy: u.officer.id });
    expect(done.payments[1]).toMatchObject({ cancelledAt: null, paidBy: u.officer.id });
    expect(done.amounts).toMatchObject({ withholding: 33_000, payable: 967_000 });
  });

  it("반려 → 고쳐 다시 제출(2회차) → 승인", async () => {
    const e = await make();
    await e.run(u.member, "submit");
    await expect(e.run(u.lead, "reject", { comment: " " })).rejects.toMatchObject({
      code: "COMMENT_REQUIRED",
    });
    await e.run(u.lead, "reject", { comment: "증빙 확인" });
    expect(await detail(e.id)).toMatchObject({ status: "rejected", currentSeq: null });
    await e.run(u.member, "edit", { data: { ...sample, supplyKrw: won(500_000) } });
    expect(await detail(e.id)).toMatchObject({ status: "rejected", amounts: null });
    await e.run(u.member, "submit");
    await e.run(u.lead, "approve");
    await e.run(u.officer, "approve");

    const done = await detail(e.id);
    expect(done).toMatchObject({ status: "approved", round: 2, previewPayable: 483_500 });
    expect(done.steps.map((s) => s.round)).toEqual([1, 1, 2, 2]);
    expect(done.events.map((x) => x.kind)).toEqual(["rejected", "approved", "approved"]);
  });

  it("승인 취소는 cancelled 줄을 덧붙이고 차례를 되돌린다", async () => {
    const e = await approvedExpense();
    await expect(e.run(u.lead, "cancel_approval")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await e.run(u.officer, "cancel_approval");
    expect(await detail(e.id)).toMatchObject({ status: "submitted", currentSeq: 2 });
    await e.run(u.lead, "cancel_approval");
    expect(await detail(e.id)).toMatchObject({ status: "submitted", currentSeq: 1 });
    await expect(e.run(u.member, "withdraw")).rejects.toMatchObject({ code: "ALREADY_APPROVED" });
    expect((await detail(e.id)).events.map((x) => x.kind)).toEqual([
      "approved",
      "approved",
      "cancelled",
      "cancelled",
    ]);
  });

  it("회수한 초안은 다시 낼 수 있지만 지울 수 없고, 낸 적 없는 초안만 지운다", async () => {
    const e = await make();
    await e.run(u.member, "submit");
    await e.run(u.member, "withdraw");
    await expect(e.run(u.member, "delete")).rejects.toMatchObject({ code: "HAS_HISTORY" });
    await e.run(u.member, "submit");
    expect(await detail(e.id)).toMatchObject({ status: "submitted", round: 2 });

    const fresh = await make();
    await fresh.run(u.member, "delete");
    await expect(detail(fresh.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("동시 처리", () => {
  const race = async (run: (db: typeof t.db) => Promise<unknown>) => {
    const results = await Promise.allSettled([run(t.db), run(other.db)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect(results.find((r) => r.status === "rejected")).toMatchObject({
      reason: { code: "CONFLICT" },
    });
  };

  it("동시에 승인하면 하나만 성공", async () => {
    const e = await make();
    await e.run(u.member, "submit");
    await race((db) =>
      db.transaction((tx) =>
        transition(tx, e.id, "approve", u.lead, clock, { version: e.version }),
      ),
    );
    expect(await t.db.select().from(approvalEvents)).toHaveLength(1);
  });

  it("동시에 지급하면 하나만 성공", async () => {
    const e = await approvedExpense();
    await race((db) =>
      db.transaction((tx) => transition(tx, e.id, "pay", u.officer, clock, { version: e.version, payDate: "2026-12-24" })),
    );
    expect((await detail(e.id)).payments).toHaveLength(1);
  });

  it("옛 화면(지난 version)의 행동은 CONFLICT", async () => {
    const e = await make();
    const stale = e.version;
    await e.run(u.member, "submit");
    await e.run(u.member, "withdraw");
    await e.run(u.member, "edit", { data: { ...sample, supplyKrw: won(2_000_000) } });
    await e.run(u.member, "submit");
    await expect(
      t.db.transaction((tx) => transition(tx, e.id, "approve", u.lead, clock, { version: stale })),
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
});

describe("날짜별 세율", () => {
  it("지급 때 지급일 세율로 다시 셈해 저장하고, 지급 뒤 금액은 payments 를 쓴다", async () => {
    await t.db.insert(settings).values({
      key: "withholding",
      value: { rate: 880, unit: 10, mode: "floor", minimum: 0 },
      validFrom: "2027-01-01",
    });
    const e = await approvedExpense();
    expect((await detail(e.id)).amounts).toMatchObject({ withholding: 33_000 });

    const later = fixedClock("2026-12-31T15:00:00Z"); // KST 2027-01-01 00:00
    await t.db.transaction((tx) =>
      transition(tx, e.id, "pay", u.officer, later, { version: e.version, payDate: "2027-01-01" }),
    );
    const done = await detail(e.id);
    expect(done.previewWithholding).toBe(33_000);
    expect(done.amounts).toMatchObject({ withholding: 88_000, payable: 912_000 });
    expect(done.payments[0]?.taxInputs).toEqual({
      taxRule: "withholding",
      rate: { rate: 880, unit: 10, mode: "floor", minimum: 0 },
      recipients: 1,
      evidenceDate: "2026-12-01",
      payDate: "2027-01-01",
    });
    expect(done.payments[0]?.formula).toContain("8.8%");
  });

  it("부가세는 증빙일 세율", async () => {
    await t.db
      .insert(settings)
      .values({ key: "vat", value: { rate: 1200, unit: 1, mode: "round" }, validFrom: "2026-12-10" });
    const e = await draft(t.db, u.member, clock, { ...sample, taxRule: "vat_added" });
    await e.run(u.member, "submit");
    expect((await detail(e.id)).previewVat).toBe(100_000);
  });

  it("설정이 없으면 코드 기본값으로 메우지 않고 오류", async () => {
    await t.db.delete(settings).where(eq(settings.key, "withholding"));
    const e = await make();
    await expect(e.run(u.member, "submit")).rejects.toMatchObject({
      code: "SETTING_INVALID",
      field: "withholding",
    });
  });

  it("부가세를 더해 상한을 넘으면 공급가 입력 오류", async () => {
    const e = await draft(t.db, u.member, clock, {
      ...sample,
      taxRule: "vat_added",
      supplyKrw: won(1_000_000_000_000_000),
    });
    await expect(e.run(u.member, "submit")).rejects.toMatchObject({
      code: "INVALID_INPUT",
      field: "supplyKrw",
    });
  });
});

describe("서버가 막는 것", () => {
  it("남의 지출결의는 보이지도 않고 건드릴 수도 없다", async () => {
    const e = await make();
    await expect(detail(e.id, u.other)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(e.run(u.other, "submit")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(await t.db.transaction((tx) => listExpenses(tx, u.other))).toEqual([]);
    expect(await t.db.transaction((tx) => listExpenses(tx, u.member))).toHaveLength(1);
    expect(await t.db.transaction((tx) => listExpenses(tx, u.officer))).toHaveLength(1);
  });

  it("결재 전 팀장은 못 보고, 결재 줄에 박힌 뒤에는 역할이 바뀌어도 본다", async () => {
    const e = await make();
    await expect(detail(e.id, u.lead)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await e.run(u.member, "submit");
    await t.db.update(users).set({ role: "member" }).where(eq(users.id, u.lead.id));
    await t.db.update(users).set({ role: "lead" }).where(eq(users.id, u.other.id));
    const demoted: Actor = { id: u.lead.id, role: "member" };
    expect((await detail(e.id, demoted)).actions).toEqual(["approve", "reject"]);
    await expect(e.run({ id: u.other.id, role: "lead" }, "approve")).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    await e.run(demoted, "approve");
  });

  it("차례 아닌 결재자·지급자 아닌 사람은 FORBIDDEN", async () => {
    const e = await make();
    await e.run(u.member, "submit");
    await expect(e.run(u.officer, "approve")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(e.run(u.member, "approve")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await e.run(u.lead, "approve");
    await e.run(u.officer, "approve");
    await expect(e.run(u.admin, "pay")).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("결재함은 내 차례만", async () => {
    const e = await make();
    await e.run(u.member, "submit");
    const inbox = async (actor: Actor) =>
      (await t.db.transaction((tx) => listInbox(tx, actor, clock))).map((x) => x.id);
    expect(await inbox(u.lead)).toEqual([e.id]);
    expect(await inbox(u.officer)).toEqual([]);
    expect(await inbox(u.admin)).toEqual([]);
    await e.run(u.lead, "approve");
    expect(await inbox(u.lead)).toEqual([]);
    expect(await inbox(u.officer)).toEqual([e.id]);
  });

  it("경영관리 담당 미지정이면 관리자가 결재·지급", async () => {
    await t.db.update(settings).set({ value: null }).where(eq(settings.key, "finance_officer_id"));
    const e = await make();
    await e.run(u.member, "submit");
    await e.run(u.lead, "approve");
    expect(await t.db.transaction((tx) => listInbox(tx, u.admin, clock))).toHaveLength(1);
    await expect(e.run(u.officer, "approve")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await e.run(u.admin, "approve");
    await e.run(u.admin, "pay");
    const done = await detail(e.id);
    expect(done).toMatchObject({ status: "paid", payerId: null });
    expect(done.steps.map((s) => [s.approverRole, s.approverId])).toEqual([
      ["lead", u.lead.id],
      ["admin", null],
    ]);
    expect(await t.db.select().from(approvalSteps)).toHaveLength(2);
  });

  it("만들기는 작성자를 본인으로 박는다", async () => {
    const { id } = await t.db.transaction((tx) => createExpense(tx, u.member, clock, sample));
    expect(await detail(id)).toMatchObject({ authorId: u.member.id, status: "draft", round: 0 });
  });
});
