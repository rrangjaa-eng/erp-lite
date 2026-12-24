import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { payments, settings, users } from "../../db/schema";
import type { Actor } from "../../src/flow/permissions";
import { getExpense, listExpenses, listInbox, payQueue, revealAccount } from "../../src/flow/queries";
import { payMany } from "../../src/flow/pay-many";
import { won } from "../../src/money";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { draft, sample, type ExpenseData } from "../helpers/flow";

const clock = fixedClock("2026-12-24T03:00:00Z");
const FULL = sample.payeeAccountNo;

let t: Awaited<ReturnType<typeof openTestDb>>;
let u: Awaited<ReturnType<typeof t.reset>>;

beforeAll(async () => {
  t = await openTestDb();
});
afterAll(() => t.sql.end());
beforeEach(async () => {
  u = await t.reset();
});

const detail = (id: number, actor: Actor = u.admin) =>
  t.db.transaction((tx) => getExpense(tx, actor, id, clock));
/** 담당도 지출결의를 올릴 수 있게 팀장이 있는 팀으로 옮긴다. */
const officerJoinsSales = () =>
  t.db.update(users).set({ teamId: u.member.teamId }).where(eq(users.id, u.officer.id));
const reveal = (id: number, actor: Actor) =>
  t.db.transaction((tx) => revealAccount(tx, actor, id, clock));
const queue = (actor: Actor) => t.db.transaction((tx) => payQueue(tx, actor, clock));

async function approved(data: ExpenseData = sample, author: Actor = u.member) {
  const e = await draft(t.db, author, clock, data);
  await e.run(author, "submit");
  if (author.id !== u.lead.id) await e.run(u.lead, "approve");
  if (author.id !== u.officer.id) await e.run(u.officer, "approve");
  return e;
}

describe("계좌", () => {
  it("모든 조회는 가린 번호만 돌려준다", async () => {
    const e = await draft(t.db, u.member, clock);
    await e.run(u.member, "submit");
    const inbox = await t.db.transaction((tx) => listInbox(tx, u.lead, clock));
    await e.run(u.lead, "approve");
    await e.run(u.officer, "approve");
    const waiting = await queue(u.officer);
    await e.run(u.officer, "pay");
    const list = await t.db.transaction((tx) => listExpenses(tx, u.admin));
    const one = await detail(e.id);
    for (const read of [inbox, waiting, list, one]) {
      expect(JSON.stringify(read)).not.toContain(FULL);
      expect(JSON.stringify(read)).toContain("***4821");
      expect(JSON.stringify(read)).toContain("국민은행");
    }
    expect(one.payments[0]?.payeeAccountNo).toBe("***4821");
  });

  it("지급 줄은 지급 때 계좌를 복사해 두고, 뒤에 계좌를 고쳐도 그대로다", async () => {
    const e = await approved();
    await e.run(u.officer, "pay");
    await e.run(u.officer, "cancel_payment", { reason: "계좌 오류" });
    await e.run(u.officer, "cancel_approval");
    await e.run(u.officer, "reject", { comment: "계좌 확인" });
    await e.run(u.member, "edit", {
      data: { ...sample, payeeBank: "신한은행", payeeAccountNo: "999999990000" },
    });
    await e.run(u.member, "submit");
    await e.run(u.lead, "approve");
    await e.run(u.officer, "approve");
    await e.run(u.officer, "pay");

    const rows = await t.db.select().from(payments).orderBy(payments.id);
    expect(rows.map((p) => [p.payeeBank, p.payeeAccountNo, p.payeeAccountHolder])).toEqual([
      ["국민은행", FULL, "홍길동"],
      ["신한은행", "999999990000", "홍길동"],
    ]);
  });

  it("전체 번호는 작성자·지급자·관리자만", async () => {
    const e = await approved();
    const full = { bank: "국민은행", accountNo: FULL, holder: "홍길동" };
    for (const actor of [u.member, u.officer, u.admin]) {
      expect(await reveal(e.id, actor)).toEqual(full);
    }
    // 팀장은 결재자라 지출결의는 보지만 번호는 못 본다. 열람 역할(finance)도 같다.
    await expect(reveal(e.id, u.lead)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(reveal(e.id, { id: u.other.id, role: "finance" })).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(reveal(e.id, u.other)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await detail(e.id, u.officer)).actions).toContain("view_account");
    expect((await detail(e.id, u.lead)).actions).not.toContain("view_account");
  });
});

describe("지급일", () => {
  it("제출일보다 앞서거나 31일 넘게 뒤면 거부하고 아무것도 안 바뀐다", async () => {
    const e = await approved();
    for (const payDate of ["2026-12-23", "2027-01-25"]) {
      await expect(e.run(u.officer, "pay", { payDate })).rejects.toMatchObject({
        code: "INVALID_INPUT",
        field: "payDate",
      });
    }
    await expect(e.run(u.officer, "pay", { payDate: undefined })).rejects.toMatchObject({
      field: "payDate",
    });
    expect((await detail(e.id)).status).toBe("approved");
    await e.run(u.officer, "pay", { payDate: "2027-01-24" });
    expect((await detail(e.id)).payments[0]?.payDate).toBe("2027-01-24");
  });
});

describe("지급 대상", () => {
  it("내가 지급자인 승인 건만, 은행 순, 합계는 저장값의 합", async () => {
    await officerJoinsSales();
    const a = await approved();
    const b = await approved({
      ...sample,
      taxRule: "vat_added",
      supplyKrw: won(200_000),
      payeeBank: "가나은행",
    });
    const mine = await approved(sample, u.officer); // 작성자가 담당이면 지급자는 관리자
    const waiting = await draft(t.db, u.member, clock);
    await waiting.run(u.member, "submit");

    const q = await queue(u.officer);
    expect(q.items.map((x) => x.id)).toEqual([b.id, a.id]);
    expect(q.items[0]).toMatchObject({
      version: b.version,
      payeeAccountNo: "***4821",
      amounts: { vat: 20_000, payable: 220_000 },
    });
    expect(q.summary).toEqual({
      supply: 1_200_000,
      vat: 20_000,
      withholding: 33_000,
      companyBorne: 0,
      payable: 1_187_000,
    });
    expect((await queue(u.admin)).items.map((x) => x.id)).toEqual([mine.id]);
    expect((await queue(u.member)).items).toEqual([]);
    expect((await queue(u.lead)).summary.payable).toBe(0);
  });
});

describe("여러 건 지급", () => {
  const many = (actor: Actor, items: { id: number; version: number }[], payDate: string) =>
    payMany(t.db, actor, clock, {
      items: items.map((e) => ({ expenseId: e.id, version: e.version })),
      payDate,
    });

  it("되는 것만 지급하고 건별 결과를 돌려준다", async () => {
    await officerJoinsSales();
    const ok = await approved();
    const done = await approved();
    const staleVersion = done.version;
    await done.run(u.officer, "pay");
    // 담당이 작성한 건은 지급자가 관리자라 담당에게는 지급 권한이 없다.
    const own = await approved(sample, u.officer);
    const hidden = await draft(t.db, u.other, clock);

    // 전부 보기(finance 역할)가 아닌 담당이면 남의 초안은 보이지도 않는다.
    const payer: Actor = { id: u.officer.id, role: "member" };
    const results = await many(
      payer,
      [ok, { id: done.id, version: staleVersion }, own, hidden],
      "2026-12-24",
    );
    const [paid] = await t.db.select().from(payments).where(eq(payments.expenseId, ok.id));
    expect(results).toEqual([
      { expenseId: ok.id, ok: true, paymentId: paid!.id },
      { expenseId: done.id, ok: false, code: "CONFLICT" },
      { expenseId: own.id, ok: false, code: "FORBIDDEN" },
      { expenseId: hidden.id, ok: false, code: "NOT_FOUND" },
    ]);
    expect((await detail(ok.id)).status).toBe("paid");
    expect((await detail(own.id)).status).toBe("approved");
    expect(await t.db.select().from(payments)).toHaveLength(2);
  });

  it("지급일 세율로 셈해 저장한다", async () => {
    await t.db.insert(settings).values({
      key: "withholding",
      value: { rate: 880, unit: 10, mode: "floor", minimum: 0 },
      validFrom: "2027-01-01",
    });
    const e = await approved();
    await many(u.officer, [e], "2027-01-01");
    expect((await detail(e.id)).payments[0]).toMatchObject({
      withholding: 88_000,
      payable: 912_000,
      payDate: "2027-01-01",
    });
  });
});
