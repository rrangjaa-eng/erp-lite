import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approvalSteps, evidenceFiles, expenses, payments, users } from "../../db/schema";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { draft } from "../helpers/flow";

const clock = fixedClock("2026-12-24T03:00:00Z");

let t: Awaited<ReturnType<typeof openTestDb>>;
let u: Awaited<ReturnType<typeof t.reset>>;
let id: number;

beforeAll(async () => {
  t = await openTestDb();
});
afterAll(() => t.sql.end());
beforeEach(async () => {
  u = await t.reset();
  id = (await draft(t.db, u.member, clock)).id;
});

/** drizzle 은 DB 오류를 감싸므로 원인에서 제약 이름을 꺼낸다. */
const violates = async (query: PromiseLike<unknown>, constraint: string) => {
  await expect(query).rejects.toMatchObject({ cause: { constraint_name: constraint } });
};

const payment = () => ({
  expenseId: id,
  vat: 0,
  withholding: 0,
  companyBorne: 0,
  payable: 1,
  taxInputs: {},
  formula: "-",
  payDate: "2026-12-24",
  payeeBank: "국민은행",
  payeeAccountNo: "123456789012",
  payeeAccountHolder: "홍길동",
  paidAt: clock.now(),
  paidBy: u.officer.id,
});

describe("DB 가 지키는 것", () => {
  it("취소 안 된 지급은 지출결의당 1건", async () => {
    await t.db.insert(payments).values(payment());
    await violates(t.db.insert(payments).values(payment()), "payments_one_active");
    await t.db
      .update(payments)
      .set({ cancelledAt: clock.now(), cancelledBy: u.admin.id, cancelReason: "x" });
    await t.db.insert(payments).values(payment());
  });

  it("지급 취소 세 칸은 함께", async () => {
    await violates(
      t.db.insert(payments).values({ ...payment(), cancelReason: "x" }),
      "payments_cancel_all_or_none",
    );
  });

  it("팀장은 팀에 1명", async () => {
    await violates(
      t.db.update(users).set({ role: "lead" }).where(eq(users.id, u.member.id)),
      "users_one_lead_per_team",
    );
  });

  it.each([-1, 1_000_000_000_000_001])("금액 %s 는 거부", async (supplyKrw) => {
    await violates(t.db.update(expenses).set({ supplyKrw }), "expenses_supply_krw_range");
    await violates(
      t.db.insert(payments).values({ ...payment(), payable: supplyKrw }),
      "payments_payable_range",
    );
  });

  it("차례(current_seq)는 결재 중일 때만", async () => {
    await violates(t.db.update(expenses).set({ currentSeq: 1 }), "expenses_seq_only_submitted");
  });

  it("관리자 단계만 결재자가 비어 있다", async () => {
    const step = { expenseId: id, round: 1, seq: 1 };
    await violates(
      t.db.insert(approvalSteps).values({ ...step, approverRole: "lead", approverId: null }),
      "approval_steps_approver_pinned",
    );
    await violates(
      t.db.insert(approvalSteps).values({ ...step, approverRole: "admin", approverId: u.admin.id }),
      "approval_steps_approver_pinned",
    );
  });

  it("계좌 번호는 숫자 6~20자리", async () => {
    for (const payeeAccountNo of ["12345", "123-456789", "1".repeat(21)]) {
      await violates(
        t.db.update(expenses).set({ payeeAccountNo }),
        "expenses_payee_account_no_digits",
      );
      await violates(
        t.db.insert(payments).values({ ...payment(), payeeAccountNo }),
        "payments_payee_account_no_digits",
      );
    }
  });

  it("초안이 아니면 제출 시각이 있어야 한다", async () => {
    await violates(t.db.update(expenses).set({ status: "approved" }), "expenses_submitted_at_kept");
  });

  it.each([0, 10 * 1024 * 1024 + 1])("증빙 크기 %s 는 거부", async (sizeBytes) => {
    await violates(
      t.db.insert(evidenceFiles).values({
        expenseId: id,
        fileName: "a.pdf",
        mime: "application/pdf",
        sizeBytes,
        sha256: "x",
        storageKey: "k",
        uploadedBy: u.member.id,
        uploadedAt: clock.now(),
      }),
      "evidence_files_size_range",
    );
  });

  it("없는 사람은 가리킬 수 없다(FK)", async () => {
    await violates(t.db.update(expenses).set({ payerId: 9999 }), "expenses_payer_id_users_id_fk");
  });
});
