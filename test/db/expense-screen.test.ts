import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { formOptions, myExpenses, previewExpense } from "../../src/flow/expense-screen";
import { fixedClock } from "../helpers/clock";
import { DATABASE_URL, openTestDb } from "../helpers/db";
import { approveAll, draft, sample } from "../helpers/flow";
import { samples } from "../helpers/files";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    set: () => {},
  }),
}));

const clock = fixedClock("2026-12-24T03:00:00Z");

let t: Awaited<ReturnType<typeof openTestDb>>;
let u: Awaited<ReturnType<typeof t.reset>>;

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", DATABASE_URL);
  vi.stubEnv("DEV_LOGIN", "1");
  t = await openTestDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await t.sql.end();
});
beforeEach(async () => {
  u = await t.reset();
  jar.clear();
});

const list = (who: typeof u.member) => t.db.transaction((tx) => myExpenses(tx, who, clock));
const form = (who: typeof u.member, id?: number) =>
  t.db.transaction((tx) => formOptions(tx, who, clock, id));
const preview = (who: typeof u.member, data: Partial<typeof sample> = {}) =>
  t.db.transaction((tx) => previewExpense(tx, who, clock, { ...sample, ...data }));

describe("내 지출결의", () => {
  it("내가 쓴 것만, 저장된 금액·식과 결재 줄을 준다", async () => {
    const e = await draft(t.db, u.member, clock);
    await e.run(u.member, "submit");
    await e.run(u.lead, "approve");
    await draft(t.db, u.other, clock);

    const { items, paid } = await list(u.member);
    expect(paid).toEqual({ count: 0, thisMonth: 0, total: "0" });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      id: e.id,
      status: "submitted",
      stage: "going",
      title: "강의료",
      payeeName: "홍길동",
      payable: 967_000,
      submittedOn: "2026-12-24",
      paidOn: null,
      returned: null,
      steps: [
        { label: "팀장", name: "팀장", done: true, current: false, isPay: false },
        { label: "경영관리", name: "경영관리", done: false, current: true, isPay: false },
        { label: "지급", name: "경영관리", done: false, current: false, isPay: true },
      ],
    });
    expect(items[0]!.formula).toContain("원천징수");
    expect(JSON.stringify(items)).not.toContain(sample.payeeAccountNo);
  });

  it("반려·돌려보낸 건은 누가 왜 그랬는지와 낸 회차의 금액", async () => {
    const e = await draft(t.db, u.member, clock);
    await e.run(u.member, "submit");
    await e.run(u.lead, "reject", { comment: "영수증이 흐려요" });
    const [item] = (await list(u.member)).items;
    expect(item).toMatchObject({
      status: "rejected",
      payable: 967_000,
      returned: { label: "팀장", name: "팀장", reason: "영수증이 흐려요" },
    });
  });

  it("낸 적 없는 초안은 금액이 없고, 지급한 건은 지급일이 있다", async () => {
    await draft(t.db, u.member, clock);
    const e = await draft(t.db, u.member, clock);
    await e.run(u.member, "submit");
    await approveAll(t.db, e);
    await e.run(u.officer, "pay");
    const { items, paid } = await list(u.member);
    expect(paid).toEqual({ count: 1, thisMonth: 1, total: "967000" });
    expect(items.map((i) => [i.status, i.payable, i.paidOn])).toEqual([
      ["paid", 967_000, "2026-12-24"],
      ["draft", null, null],
    ]);
  });
});

describe("새로 쓰기", () => {
  it("고를 수 있는 세금 종류·비목과 오늘", async () => {
    const data = await form(u.member);
    expect(data.kinds.map((k) => k.method)).toEqual([
      "none",
      "vat_added",
      "withholding",
      "withholding",
      "company_borne",
    ]);
    expect(data.categories).toEqual([{ id: 1, name: "일반" }]);
    expect(data.today).toBe("2026-12-24");
    expect(data.expense).toBeNull();
  });

  it("내 초안을 열면 계좌 번호 전체와 올린 파일이 온다", async () => {
    vi.stubEnv("EVIDENCE_STORE", "local");
    vi.stubEnv("EVIDENCE_DIR", "/tmp/erp-screen-test");
    const e = await draft(t.db, u.member, clock);
    const { attachEvidence } = await import("../../src/flow/evidence");
    await attachEvidence(t.db, u.member, clock, {
      expenseId: e.id,
      version: e.version,
      slot: "receipt",
      file: new File([samples.allowed["image/jpeg"]], "영수증.jpg"),
    });
    const { expense } = await form(u.member, e.id);
    expect(expense).toMatchObject({
      id: e.id,
      version: 2,
      payeeAccountNo: sample.payeeAccountNo,
      supplyKrw: 1_000_000,
      files: [{ fileName: "영수증.jpg", inNextRound: true, account: false, sent: false }],
    });
  });

  it("남의 것·결재 중인 것은 열 수 없다", async () => {
    const e = await draft(t.db, u.member, clock);
    await expect(form(u.other, e.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(form(u.admin, e.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await e.run(u.member, "submit");
    await expect(form(u.member, e.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("미리보기: 서버가 셈한 금액·식과 결재 줄, 아무것도 안 쓴다", async () => {
    const data = await preview(u.member);
    expect(data.tax).toMatchObject({ withholding: 33_000, payable: 967_000 });
    expect(data.route).toMatchObject({
      ok: true,
      steps: [
        { label: "팀장", name: "팀장" },
        { label: "경영관리", name: "경영관리" },
        { label: "지급", isPay: true },
      ],
    });
    expect((await list(u.member)).items).toEqual([]);
  });

  it("결재할 사람이 없으면 이유를 준다", async () => {
    const { deactivate } = await import("../helpers/admin");
    await deactivate(t.db, u.lead.id);
    expect((await preview(u.member)).route).toEqual({ ok: false, reason: "NO_APPROVER" });
  });

  it("상한을 넘는 합계는 금액 칸 오류", async () => {
    await expect(
      preview(u.member, { taxKindId: 2, supplyKrw: 1_000_000_000_000_000 as never }),
    ).rejects.toMatchObject({ code: "INVALID_INPUT", field: "supplyKrw" });
  });

  it("능력이 없으면 고를 것도 미리보기도 FORBIDDEN", async () => {
    const { userRoles } = await import("../../db/schema");
    const { eq } = await import("drizzle-orm");
    await t.db.delete(userRoles).where(eq(userRoles.userId, u.other.id));
    await expect(list(u.other)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(form(u.other)).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(preview(u.other)).rejects.toMatchObject({ code: "FORBIDDEN" });
    jar.set("dev_user_id", String(u.other.id));
    const a = await import("../../src/flow/action");
    expect(await a.previewExpenseAction(sample)).toEqual({ ok: false, code: "FORBIDDEN" });
    expect(await a.expenseFormData({})).toEqual({ ok: false, code: "FORBIDDEN" });
  });

  it("서버 행동: 미리보기 입력이 틀리면 칸 이름", async () => {
    jar.set("dev_user_id", String(u.member.id));
    const a = await import("../../src/flow/action");
    expect(await a.previewExpenseAction({ ...sample, supplyKrw: -1 })).toEqual({
      ok: false,
      code: "INVALID_INPUT",
      field: "supplyKrw",
    });
    expect(await a.previewExpenseAction({ ...sample, supplyKrw: "1.5" })).toMatchObject({
      field: "supplyKrw",
    });
    expect(await a.previewExpenseAction(sample)).toMatchObject({ ok: true });
    expect(await a.myExpensesData()).toMatchObject({ ok: true });
  });
});
