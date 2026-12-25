import { eq, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { Tx } from "../../db/client";
import { approvalEvents, approvalSteps, expenses, taxKindVersions, teams } from "../../db/schema";
import { loadActor } from "../../src/flow/access";
import { parseInput, vatInput } from "../../src/flow/input";
import type { Actor } from "../../src/flow/permissions";
import { getExpense, listExpenses, listInbox, payQueue } from "../../src/flow/queries";
import { createExpense, transition } from "../../src/flow/transition";
import { won } from "../../src/money";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { deactivate, dropCapability } from "../helpers/admin";
import { approveAll, draft, expectedFor, KIND, sample } from "../helpers/flow";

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
  t.db.transaction((tx) => getExpense(tx, actor, id));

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
      rounds: [{ round: 1, withholding: 33_000, payable: 967_000 }],
      amounts: { withholding: 33_000, payable: 967_000 },
    });
    await e.run(u.lead, "approve");
    expect(await detail(e.id)).toMatchObject({ status: "submitted", currentSeq: 2 });
    await e.run(u.officer, "approve");
    expect(await detail(e.id)).toMatchObject({ status: "approved", currentSeq: 3 });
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
    expect(done).toMatchObject({ status: "approved", round: 2, amounts: { payable: 483_500 } });
    expect(done.rounds.map((r) => [r.round, r.supplyKrw])).toEqual([
      [1, 1_000_000],
      [2, 500_000],
    ]);
    expect(done.steps.map((s) => s.round)).toEqual([1, 1, 1, 2, 2, 2]);
    expect(done.events.map((x) => x.kind)).toEqual(["rejected", "approved", "approved"]);
  });

  it("승인 취소는 cancelled 줄을 덧붙이고 차례를 되돌린다", async () => {
    const e = await approvedExpense();
    await expect(e.run(u.lead, "cancel_approval")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await e.run(u.officer, "cancel_approval");
    expect(await detail(e.id)).toMatchObject({ status: "submitted", currentSeq: 2 });
    // 다음 단계가 이번 회차에 이미 승인했으므로, 취소했어도 앞 단계는 못 되돌린다(지출 §4-1).
    await expect(e.run(u.lead, "cancel_approval")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await detail(e.id, u.lead)).actions).not.toContain("cancel_approval");
    await expect(e.run(u.member, "withdraw")).rejects.toMatchObject({ code: "ALREADY_APPROVED" });
    expect((await detail(e.id)).events.map((x) => x.kind)).toEqual([
      "approved",
      "approved",
      "cancelled",
    ]);
  });

  it("새 회차는 지난 회차의 다음 단계 승인과 상관없이 직전 승인을 취소한다", async () => {
    const e = await approvedExpense();
    await e.run(u.officer, "send_back", { reason: "계좌" });
    await e.run(u.member, "submit");
    await e.run(u.lead, "approve");
    await e.run(u.lead, "cancel_approval");
    expect(await detail(e.id)).toMatchObject({ status: "submitted", currentSeq: 1 });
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

  it("읽는 사이에 다른 승인이 확정돼도 뒤의 것은 CONFLICT", async () => {
    const e = await make();
    await e.run(u.member, "submit");
    const approve = (tx: Tx) =>
      transition(tx, e.id, "approve", u.lead, clock, { version: e.version });
    let release = () => {};
    let held = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const firstHeld = new Promise<void>((resolve) => (held = resolve));
    const first = other.db.transaction(async (tx) => {
      await approve(tx);
      held();
      await gate;
    });
    await firstHeld;
    // 뒤의 것이 지출결의를 읽은 뒤 판정하기 직전에 앞의 것을 확정시킨다.
    const second = t.db.transaction((tx) => {
      const execute = async (query: SQL) => {
        if (new PgDialect().sqlToQuery(query).sql.includes("may_decide")) {
          release();
          await first;
        }
        return tx.execute(query);
      };
      return approve(Object.assign(Object.create(tx), { execute }) as Tx);
    });
    const outcome = second.then(
      () => "OK",
      (error: { code: string }) => error.code,
    );
    // 읽기 전에 줄 잠금에서 기다리면, 기다리는 것을 보고 앞의 것을 확정시킨다.
    let done = false;
    void outcome.then(() => (done = true));
    while (!done) {
      const waiting = await t.sql`select 1 from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`;
      if (waiting.length > 0) break;
    }
    release();
    await first;
    expect(await outcome).toBe("CONFLICT");
  });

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
    const payDate = "2026-12-24";
    const input = { version: e.version, payDate, expected: await expectedFor(t.db, e.id, payDate) };
    await race((db) => db.transaction((tx) => transition(tx, e.id, "pay", u.officer, clock, input)));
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

const version = (kindId: number, validFrom: string, rate: number) =>
  t.db.insert(taxKindVersions).values({
    kindId,
    validFrom,
    params: { rate, unit: kindId === KIND.vat ? 1 : 10, mode: "floor", minimum: 0 },
  });

describe("날짜별 세율", () => {
  it("지급 때 지급일 세율로 다시 셈해 저장하고, 지급 뒤 금액은 payments 를 쓴다", async () => {
    await version(KIND.business, "2027-01-01", 880);
    const e = await approvedExpense();
    expect((await detail(e.id)).amounts).toMatchObject({ withholding: 33_000 });

    const later = fixedClock("2026-12-31T15:00:00Z"); // KST 2027-01-01 00:00
    const expected = await expectedFor(t.db, e.id, "2027-01-01");
    await t.db.transaction((tx) =>
      transition(tx, e.id, "pay", u.officer, later, {
        version: e.version,
        payDate: "2027-01-01",
        expected,
      }),
    );
    const done = await detail(e.id);
    expect(done.rounds[0]!.withholding).toBe(33_000);
    expect(done.amounts).toMatchObject({ withholding: 88_000, payable: 912_000 });
    expect(done.payments[0]?.taxInputs).toEqual({
      taxKindId: KIND.business,
      taxKindName: "사업소득 3.3%",
      method: "withholding",
      validFrom: "2027-01-01",
      params: { method: "withholding", rate: 880, unit: 10, mode: "floor", minimum: 0 },
      supply: 1_000_000,
      recipients: 1,
      evidenceDate: "2026-12-01",
      payDate: "2027-01-01",
      rateDate: "2027-01-01",
    });
    expect(done.payments[0]?.formula).toContain("8.8%");
  });

  it("부가세는 증빙일 세율", async () => {
    await version(KIND.vat, "2026-12-10", 1200);
    const e = await draft(t.db, u.member, clock, { ...sample, taxKindId: KIND.vat });
    await e.run(u.member, "submit");
    expect((await detail(e.id)).rounds[0]!.vat).toBe(100_000);
  });

  it("세율 줄이 없으면 코드 기본값으로 메우지 않고 오류", async () => {
    await t.db.delete(taxKindVersions).where(eq(taxKindVersions.kindId, KIND.business));
    const e = await make();
    await expect(e.run(u.member, "submit")).rejects.toMatchObject({
      code: "SETTING_INVALID",
      field: "tax_kinds",
    });
  });

  it("부가세를 더해 상한을 넘으면 공급가 입력 오류", async () => {
    const e = await draft(t.db, u.member, clock, {
      ...sample,
      taxKindId: KIND.vat,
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
    // 한 번도 안 낸 초안은 view_all 에게도 안 보인다(지출 §4-4).
    expect(await t.db.transaction((tx) => listExpenses(tx, u.officer))).toEqual([]);
    expect(await t.db.transaction((tx) => listExpenses(tx, u.admin))).toHaveLength(1);
  });

  it("결재 전 팀장은 못 보고, 팀장이 바뀌면 박힌 사람은 자격을 잃는다", async () => {
    const e = await make();
    await expect(detail(e.id, u.lead)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await e.run(u.member, "submit");
    await t.db
      .update(teams)
      .set({ leadUserId: u.other.id })
      .where(eq(teams.id, u.ids.team("사업팀")));
    expect((await detail(e.id, u.lead)).actions).toEqual([]);
    await expect(e.run(u.lead, "approve")).rejects.toMatchObject({ code: "STEP_NOT_QUALIFIED" });
    // 새 팀장은 박힌 담당자가 아니라 넘겨받기 전에는 보이지도 않는다.
    const next = await loadActor(t.db, u.other.id);
    await expect(e.run(next, "approve")).rejects.toMatchObject({ code: "NOT_FOUND" });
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
      (await t.db.transaction((tx) => listInbox(tx, actor))).map((x) => x.id);
    expect(await inbox(u.lead)).toEqual([e.id]);
    expect(await inbox(u.officer)).toEqual([]);
    expect(await inbox(u.admin)).toEqual([]);
    await e.run(u.lead, "approve");
    expect(await inbox(u.lead)).toEqual([]);
    expect(await inbox(u.officer)).toEqual([e.id]);
  });

  it("만들기는 작성자를 본인으로 박는다", async () => {
    const { id } = await t.db.transaction((tx) => createExpense(tx, u.member, clock, sample));
    expect(await detail(id)).toMatchObject({ authorId: u.member.id, status: "draft", round: 0 });
  });
});

describe("승인 뒤 지금 차례는 지급 단계", () => {
  const seqs = async (id: number) => {
    const [e] = await t.db.select().from(expenses).where(eq(expenses.id, id));
    const steps = await t.db.select().from(approvalSteps).where(eq(approvalSteps.expenseId, id));
    return { e: e!, pay: steps.find((s) => s.isPay)!.seq };
  };

  it("마지막 승인 뒤 current_seq 는 지급 단계", async () => {
    const e = await approvedExpense();
    const { e: row, pay } = await seqs(e.id);
    expect(row).toMatchObject({ status: "approved", currentSeq: pay });
  });

  it("지급하면 차례가 비고, 지급 취소 뒤 다시 지급 단계", async () => {
    const e = await approvedExpense();
    await e.run(u.officer, "pay");
    expect((await seqs(e.id)).e.currentSeq).toBeNull();
    await e.run(u.officer, "cancel_payment", { reason: "계좌 오류" });
    const { e: row, pay } = await seqs(e.id);
    expect(row).toMatchObject({ status: "approved", currentSeq: pay });
  });

  it("지급 목록과 can(pay) 가 같은 건을 고른다", async () => {
    const waiting = await approvedExpense();
    const paid = await approvedExpense();
    await paid.run(u.officer, "pay");
    const going = await make();
    await going.run(u.member, "submit");

    const compare = async () => {
      const queue = await t.db.transaction((tx) => payQueue(tx, u.officer));
      const able: number[] = [];
      for (const e of [waiting, paid, going]) {
        if ((await detail(e.id, u.officer)).actions.includes("pay")) able.push(e.id);
      }
      expect(queue.items.map((i) => i.id)).toEqual(able);
      return able;
    };
    expect(await compare()).toEqual([waiting.id]);
    await dropCapability(t.db, u.ids.role("경영관리"), "pay");
    expect(await compare()).toEqual([]);
  });
});

describe("돌려보내기와 관리자 반려", () => {
  async function approved(author: Actor) {
    const e = await draft(t.db, author, clock);
    await e.run(author, "submit");
    await approveAll(t.db, e);
    return e;
  }

  it("승인 뒤 지급 담당자가 사유를 적어 돌려보내면 rejected, 작성자가 고쳐 2회차로 낸다", async () => {
    const e = await approvedExpense();
    expect((await detail(e.id, u.officer)).actions).toContain("send_back");
    await e.run(u.officer, "send_back", { reason: "계좌 확인" });
    const back = await detail(e.id);
    expect(back).toMatchObject({ status: "rejected", currentSeq: null });
    expect(back.events.map((x) => x.kind)).toEqual(["approved", "approved", "sent_back"]);
    expect(back.events.at(-1)).toMatchObject({
      stepId: back.steps.find((s) => s.isPay)!.id,
      actorId: u.officer.id,
      comment: "계좌 확인",
    });
    await e.run(u.member, "edit", { data: { ...sample, payeeAccountNo: "999999990000" } });
    await e.run(u.member, "submit");
    expect(await detail(e.id)).toMatchObject({ status: "submitted", round: 2, currentSeq: 1 });
    expect((await detail(e.id)).steps.filter((s) => s.round === 2)).toHaveLength(3);
  });

  it.each(["", "   ", undefined])("send_back 사유 %o 는 COMMENT_REQUIRED", async (reason) => {
    const e = await approvedExpense();
    await expect(e.run(u.officer, "send_back", { reason })).rejects.toMatchObject({
      code: "COMMENT_REQUIRED",
      field: "reason",
    });
    expect((await detail(e.id)).status).toBe("approved");
  });

  it("expense.manage(작성자 아님)는 막힌 건을 반려·돌려보낼 수 있다", async () => {
    const going = await make();
    await going.run(u.member, "submit");
    const waiting = await approvedExpense();
    await deactivate(t.db, u.lead.id);
    await deactivate(t.db, u.officer.id);
    await going.run(u.admin, "reject", { comment: "담당자 없음" });
    await waiting.run(u.admin, "send_back", { reason: "담당자 없음" });
    for (const e of [going, waiting]) {
      const done = await detail(e.id);
      expect(done.status).toBe("rejected");
      expect(done.events.at(-1)?.actorId).toBe(u.admin.id);
    }
  });

  it("expense.manage 라도 자기 건은 반려·돌려보내기를 못 한다", async () => {
    const going = await draft(t.db, u.admin, clock);
    await going.run(u.admin, "submit");
    await expect(going.run(u.admin, "reject", { comment: "취소" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    const waiting = await approved(u.admin);
    await expect(waiting.run(u.admin, "send_back", { reason: "취소" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
  });

  it("지급 취소 뒤에는 승인 취소가 안 되고 send_back 은 된다", async () => {
    const e = await approvedExpense();
    await e.run(u.officer, "pay");
    await e.run(u.officer, "cancel_payment", { reason: "계좌 오류" });
    expect((await detail(e.id, u.officer)).actions).not.toContain("cancel_approval");
    await expect(e.run(u.officer, "cancel_approval")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await e.run(u.officer, "send_back", { reason: "계좌 오류" });
    expect((await detail(e.id)).status).toBe("rejected");
  });

  it("지난 회차의 지급 줄은 새 회차의 승인 취소를 막지 않는다", async () => {
    const e = await approvedExpense();
    await e.run(u.officer, "pay");
    await e.run(u.officer, "cancel_payment", { reason: "계좌 오류" });
    await e.run(u.officer, "send_back", { reason: "계좌 오류" });
    await e.run(u.member, "submit");
    await approveAll(t.db, e);
    await e.run(u.officer, "cancel_approval");
    expect((await detail(e.id)).status).toBe("submitted");
  });
});

describe("부가세 공제 구분", () => {
  const set = (e: Awaited<ReturnType<typeof make>>, actor: Actor, value = "deductible" as const) =>
    e.run(actor, "set_vat_deductibility", { vatDeductibility: value });

  it("작성자와 expense.manage 는 초안·반려에서 바꾼다(다른 칸은 그대로)", async () => {
    const e = await make();
    const before = await detail(e.id, u.member);
    await set(e, u.member);
    expect(await detail(e.id, u.member)).toMatchObject({
      vatDeductibility: "deductible",
      title: before.title,
      supplyKrw: before.supplyKrw,
      status: "draft",
    });
    await e.run(u.member, "submit");
    await e.run(u.lead, "reject", { comment: "다시" });
    await e.run(u.admin, "set_vat_deductibility", { vatDeductibility: "non_deductible" });
    expect(await detail(e.id)).toMatchObject({
      vatDeductibility: "non_deductible",
      status: "rejected",
    });
  });

  it("view_all·결재자는 FORBIDDEN, 제출 중이면 INVALID_STATE", async () => {
    const e = await make();
    await e.run(u.member, "submit");
    await e.run(u.lead, "reject", { comment: "다시" });
    for (const actor of [u.officer, u.lead]) {
      await expect(set(e, actor)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
    await e.run(u.member, "submit");
    await expect(set(e, u.member)).rejects.toMatchObject({ code: "INVALID_STATE" });
  });

  it("이미 낸 회차의 값은 그대로, 다음 제출에 새 값", async () => {
    const e = await make();
    await e.run(u.member, "submit");
    await e.run(u.lead, "reject", { comment: "다시" });
    await set(e, u.member);
    await e.run(u.member, "submit");
    const { rounds } = await detail(e.id);
    expect(rounds.map((r) => r.vatDeductibility)).toEqual(["undetermined", "deductible"]);
  });

  it.each(["maybe", "", 1, undefined])("서버 행동: %p 는 INVALID_INPUT", (value) => {
    expect(() => parseInput(vatInput, { expenseId: 1, version: 1, value })).toThrow(
      "INVALID_INPUT (value)",
    );
  });
});
