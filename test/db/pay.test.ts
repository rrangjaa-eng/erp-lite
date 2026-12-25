import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expenseRounds, payments, taxKindVersions } from "../../db/schema";
import type { Actor } from "../../src/flow/permissions";
import { getExpense, listExpenses, listInbox, payQueue, revealAccount } from "../../src/flow/queries";
import { payPreview } from "../../src/flow/pay";
import { payMany } from "../../src/flow/pay-many";
import { won } from "../../src/money";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { dropCapability } from "../helpers/admin";
import { approveAll, draft, expectedFor, KIND, sample, type ExpenseData } from "../helpers/flow";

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
  t.db.transaction((tx) => getExpense(tx, actor, id));
const reveal = (id: number, actor: Actor) =>
  t.db.transaction((tx) => revealAccount(tx, actor, id));
const queue = (actor: Actor) => t.db.transaction((tx) => payQueue(tx, actor));

async function approved(data: ExpenseData = sample, author: Actor = u.member) {
  const e = await draft(t.db, author, clock, data);
  await e.run(author, "submit");
  await approveAll(t.db, e);
  return e;
}

describe("계좌", () => {
  it("모든 조회는 가린 번호만 돌려준다", async () => {
    const e = await draft(t.db, u.member, clock);
    await e.run(u.member, "submit");
    const inbox = await t.db.transaction((tx) => listInbox(tx, u.lead));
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
    expect(one.rounds[0]?.payeeAccountNo).toBe("***4821");
  });

  it("지급은 그 회차 제출본을 가리켜, 뒤에 계좌를 고쳐도 지난 지급의 계좌는 그대로다", async () => {
    const e = await approved();
    await e.run(u.officer, "pay");
    await e.run(u.officer, "cancel_payment", { reason: "계좌 오류" });
    await e.run(u.officer, "send_back", { reason: "계좌 확인" });
    await e.run(u.member, "edit", {
      data: { ...sample, payeeBank: "신한은행", payeeAccountNo: "999999990000" },
    });
    await e.run(u.member, "submit");
    await approveAll(t.db, e);
    await e.run(u.officer, "pay");

    const rows = await t.db
      .select({ round: payments.round, account: expenseRounds.payeeAccountNo })
      .from(payments)
      .innerJoin(
        expenseRounds,
        and(
          eq(expenseRounds.expenseId, payments.expenseId),
          eq(expenseRounds.round, payments.round),
        ),
      )
      .orderBy(payments.id);
    expect(rows).toEqual([
      { round: 1, account: FULL },
      { round: 2, account: "999999990000" },
    ]);
  });

  it("전체 번호는 작성자·지급자·관리자만", async () => {
    const e = await approved();
    const full = { bank: "국민은행", accountNo: FULL, holder: "홍길동" };
    for (const actor of [u.member, u.officer, u.admin]) {
      expect(await reveal(e.id, actor)).toEqual(full);
    }
    // 팀장은 결재자라 지출결의는 보지만 번호는 못 본다.
    await expect(reveal(e.id, u.lead)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(reveal(e.id, u.other)).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await detail(e.id, u.officer)).actions).toContain("view_account");
    expect((await detail(e.id, u.lead)).actions).not.toContain("view_account");
  });
});

describe("지급일", () => {
  it("제출일보다 앞서거나 오늘보다 뒤면 거부하고 아무것도 안 바뀐다", async () => {
    const e = await approved();
    for (const payDate of ["2026-12-23", "2026-12-25"]) {
      await expect(e.run(u.officer, "pay", { payDate })).rejects.toMatchObject({
        code: "INVALID_INPUT",
        field: "payDate",
      });
    }
    await expect(e.run(u.officer, "pay", { payDate: undefined })).rejects.toMatchObject({
      field: "payDate",
    });
    expect((await detail(e.id)).status).toBe("approved");
    await e.run(u.officer, "pay", { payDate: "2026-12-24" });
    expect((await detail(e.id)).payments[0]?.payDate).toBe("2026-12-24");
  });
});

describe("지급 대상", () => {
  it("내가 지급자인 승인 건만, 은행 순, 합계는 저장값의 합", async () => {
    const a = await approved();
    const b = await approved({
      ...sample,
      taxKindId: KIND.vat,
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
      supply: "1200000",
      vat: "20000",
      withholding: "33000",
      companyBorne: "0",
      payable: "1187000",
    });
    expect((await queue(u.admin)).items.map((x) => x.id)).toEqual([mine.id]);
    expect((await queue(u.member)).items).toEqual([]);
    expect((await queue(u.lead)).summary.payable).toBe("0");
  });
});

describe("여러 건 지급", () => {
  const many = async (
    actor: Actor,
    items: { id: number; version: number }[],
    payDate: string,
    now = clock,
  ) =>
    payMany(t.db, actor, now, {
      items: await Promise.all(
        items.map(async (e) => ({
          expenseId: e.id,
          version: e.version,
          // 낸 적 없는 건은 화면에 예상값이 없다. 볼 수 없어 셈하기 전에 걸린다.
          expected: (await expectedFor(t.db, e.id, payDate))!,
        })),
      ),
      payDate,
    });

  it("되는 것만 지급하고 건별 결과를 돌려준다", async () => {
    // 전부 보기가 없는 담당이면 남의 초안은 보이지도 않는다.
    await dropCapability(t.db, u.ids.role("경영관리"), "expense.view_all");
    const ok = await approved();
    const done = await approved();
    const staleVersion = done.version;
    await done.run(u.officer, "pay");
    // 담당이 작성한 건은 지급자가 관리자라 담당에게는 지급 권한이 없다.
    const own = await approved(sample, u.officer);
    const hidden = await draft(t.db, u.other, clock);

    const results = await many(
      u.officer,
      [ok, { id: done.id, version: staleVersion }, own, hidden],
      "2026-12-24",
    );
    const [paid] = await t.db.select().from(payments).where(eq(payments.expenseId, ok.id));
    expect(results).toEqual([
      { expenseId: ok.id, ok: true, paymentId: paid!.id, payable: 967_000 },
      { expenseId: done.id, ok: false, code: "CONFLICT" },
      { expenseId: own.id, ok: false, code: "FORBIDDEN" },
      { expenseId: hidden.id, ok: false, code: "NOT_FOUND" },
    ]);
    expect((await detail(ok.id)).status).toBe("paid");
    expect((await detail(own.id)).status).toBe("approved");
    expect(await t.db.select().from(payments)).toHaveLength(2);
  });

  it("지급일 세율로 셈해 저장한다", async () => {
    await t.db.insert(taxKindVersions).values({
      kindId: KIND.business,
      validFrom: "2027-01-01",
      params: { rate: 880, unit: 10, mode: "floor", minimum: 0 },
    });
    const e = await approved();
    await many(u.officer, [e], "2027-01-01", fixedClock("2026-12-31T15:00:00Z"));
    expect((await detail(e.id)).payments[0]).toMatchObject({
      withholding: 88_000,
      payable: 912_000,
      payDate: "2027-01-01",
    });
  });
});

describe("지급 예상값", () => {
  const TODAY = "2026-12-24";
  const preview = (ids: number[], payDate = TODAY, actor: Actor = u.officer) =>
    t.db.transaction((tx) => payPreview(tx, actor, clock, { expenseIds: ids, payDate }));
  const first = async (id: number, payDate = TODAY) => {
    const [item] = await preview([id], payDate);
    if (!item?.ok) throw new Error(item?.code);
    return item;
  };
  const written = () => t.db.select().from(payments);

  it("미리보기 값 그대로 보내면 지급되고 확정값이 같다", async () => {
    const e = await approved();
    const seen = await first(e.id);
    expect(seen).toMatchObject({
      version: e.version,
      expected: { round: 1, payDate: TODAY, taxKindId: KIND.business, payable: 967_000 },
      submitted: { withholding: 33_000, payable: 967_000 },
      diff: { vat: 0, withholding: 0, companyBorne: 0, payable: 0 },
      payableNow: true,
      blockedBy: null,
    });
    expect(await written()).toEqual([]);
    await e.run(u.officer, "pay", { expected: seen.expected });
    const [paid] = await written();
    const { vat, withholding, companyBorne, payable } = seen.expected;
    expect(paid).toMatchObject({ vat, withholding, companyBorne, payable, formula: seen.formula });
  });

  it.each(["vat", "withholding", "companyBorne", "payable"] as const)(
    "%s 만 달라도 AMOUNT_CHANGED 이고 아무것도 안 쓴다",
    async (key) => {
      const e = await approved();
      const { expected } = await first(e.id);
      await expect(
        e.run(u.officer, "pay", { expected: { ...expected, [key]: won(expected[key] + 1) } }),
      ).rejects.toMatchObject({ code: "AMOUNT_CHANGED" });
      expect(await written()).toEqual([]);
      expect((await detail(e.id)).status).toBe("approved");
    },
  );

  it.each([
    ["round", 2],
    ["payDate", "2026-12-23"],
    ["taxKindId", KIND.vat],
    ["validFrom", "2001-02-03"],
  ] as const)("%s 가 다르면 AMOUNT_CHANGED", async (key, value) => {
    const e = await approved();
    const { expected } = await first(e.id);
    await expect(
      e.run(u.officer, "pay", { expected: { ...expected, [key]: value } }),
    ).rejects.toMatchObject({ code: "AMOUNT_CHANGED" });
    expect(await written()).toEqual([]);
  });

  it("예상값이 없으면 INVALID_INPUT", async () => {
    const e = await approved();
    await expect(e.run(u.officer, "pay", { expected: undefined })).rejects.toMatchObject({
      code: "INVALID_INPUT",
      field: "expected",
    });
  });

  it("미리보기 뒤 회차가 바뀌면 옛 예상값으로는 지급되지 않는다", async () => {
    const e = await approved();
    const { expected } = await first(e.id);
    await e.run(u.officer, "send_back", { reason: "확인" });
    await e.run(u.member, "submit");
    await approveAll(t.db, e);
    await expect(e.run(u.officer, "pay", { expected })).rejects.toMatchObject({
      code: "AMOUNT_CHANGED",
    });
    expect(await written()).toEqual([]);
  });

  it("증빙일이 미래인 부가세 건은 미리보기만 된다", async () => {
    const e = await approved({ ...sample, taxKindId: KIND.vat, evidenceDate: "2026-12-25" });
    const seen = await first(e.id);
    expect(seen).toMatchObject({ payableNow: false, blockedBy: "TAX_DATE_IN_FUTURE" });
    await expect(e.run(u.officer, "pay", { expected: seen.expected })).rejects.toMatchObject({
      code: "TAX_DATE_IN_FUTURE",
    });
  });

  it.each(["2026-12-23", "2026-12-25"])("지급일 %s 는 미리보기만 된다", async (payDate) => {
    const e = await approved();
    expect(await first(e.id, payDate)).toMatchObject({
      payableNow: false,
      blockedBy: "INVALID_INPUT",
    });
  });

  it("지급일 세율이 회차 때와 다르면 차이와 식이 나온다", async () => {
    await t.db.insert(taxKindVersions).values({
      kindId: KIND.business,
      validFrom: "2027-01-01",
      params: { rate: 880, unit: 10, mode: "floor", minimum: 0 },
    });
    const e = await approved();
    const seen = await first(e.id, "2027-01-01");
    expect(seen).toMatchObject({
      expected: { validFrom: "2027-01-01", withholding: 88_000, payable: 912_000 },
      diff: { vat: 0, withholding: 55_000, companyBorne: 0, payable: -55_000 },
    });
    expect(seen.formula).toContain("8.8%");
  });

  it("여러 건 지급은 한 건이 AMOUNT_CHANGED 여도 나머지를 지급한다", async () => {
    const a = await approved();
    const b = await approved();
    const items = (await preview([a.id, b.id])).map((item) => {
      if (!item.ok) throw new Error(item.code);
      return { expenseId: item.expenseId, version: item.version, expected: item.expected };
    });
    items[0]!.expected.payable = won(1);
    const results = await payMany(t.db, u.officer, clock, { items, payDate: TODAY });
    expect(results).toMatchObject([
      { expenseId: a.id, ok: false, code: "AMOUNT_CHANGED" },
      { expenseId: b.id, ok: true, payable: 967_000 },
    ]);
    expect(await written()).toHaveLength(1);
  });

  it("내 지급 차례가 아닌 건은 건별 코드로 알려 준다", async () => {
    const mine = await approved(sample, u.officer); // 지급 담당은 관리자
    const waiting = await draft(t.db, u.member, clock);
    await waiting.run(u.member, "submit");
    const paid = await approved();
    await paid.run(u.officer, "pay");
    expect(await preview([mine.id, waiting.id, paid.id, 999_999])).toEqual([
      { expenseId: mine.id, ok: false, code: "FORBIDDEN" },
      { expenseId: waiting.id, ok: false, code: "INVALID_STATE" },
      { expenseId: paid.id, ok: false, code: "INVALID_STATE" },
      { expenseId: 999_999, ok: false, code: "NOT_FOUND" },
    ]);
  });
});
