import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  approvalSteps,
  evidenceFiles,
  expenses,
  payments,
  sessions,
  users,
} from "../../db/schema";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { approveAll, draft } from "../helpers/flow";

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
  const e = await draft(t.db, u.member, clock);
  id = e.id;
  await e.run(u.member, "submit");
  await approveAll(t.db, e);
});

/** drizzle 은 DB 오류를 감싸므로 원인에서 제약 이름을 꺼낸다. */
const violates = async (query: PromiseLike<unknown>, constraint: string) => {
  await expect(query).rejects.toMatchObject({
    cause: { constraint_name: constraint },
  });
};

const payment = () => ({
  expenseId: id,
  round: 1,
  vat: 0,
  withholding: 0,
  companyBorne: 0,
  payable: 1,
  taxInputs: {},
  formula: "-",
  payDate: "2026-12-24",
  paidAt: clock.now(),
  paidBy: u.officer.id,
});

describe("DB 가 지키는 것", () => {
  it("취소 안 된 지급은 지출결의당 1건", async () => {
    await t.db.insert(payments).values(payment());
    await violates(
      t.db.insert(payments).values(payment()),
      "payments_one_active",
    );
    await t.db
      .update(payments)
      .set({
        cancelledAt: clock.now(),
        cancelledBy: u.admin.id,
        cancelReason: "x",
      });
    await t.db.insert(payments).values(payment());
  });

  it("지급 취소 세 칸은 함께", async () => {
    await t.db.insert(payments).values(payment());
    await violates(
      t.db.update(payments).set({ cancelReason: "x" }),
      "payments_cancel_all_or_none",
    );
  });

  it.each([-1, 1_000_000_000_000_001])("금액 %s 는 거부", async (supplyKrw) => {
    await violates(
      t.db.update(expenses).set({ supplyKrw }),
      "expenses_supply_krw_range",
    );
    await violates(
      t.db.insert(payments).values({ ...payment(), payable: supplyKrw }),
      "payments_payable_range",
    );
  });

  it("approved 인데 current_seq 가 null 이면 DB 가 거부", async () => {
    await violates(
      t.db.update(expenses).set({ currentSeq: null }),
      "expenses_seq_in_flight",
    );
  });

  it.each(["draft", "rejected", "paid"] as const)(
    "%s 에 current_seq 가 있으면 DB 가 거부",
    async (status) => {
      await violates(
        t.db.update(expenses).set({ status }),
        "expenses_seq_in_flight",
      );
    },
  );

  it("계좌 번호는 숫자 6~20자리", async () => {
    for (const payeeAccountNo of ["12345", "123-456789", "1".repeat(21)]) {
      await violates(
        t.db.update(expenses).set({ payeeAccountNo }),
        "expenses_payee_account_no_digits",
      );
    }
  });

  it("초안이 아니면 낸 회차가 있어야 한다", async () => {
    await violates(
      t.db.update(expenses).set({ round: 0, docNo: null }),
      "expenses_round_kept",
    );
  });

  it("지급 단계는 회차마다 하나", async () => {
    // 기록이 생긴 회차에는 단계를 더하지 못하므로(D-044) 갓 낸 건에 넣어 본다.
    const fresh = await draft(t.db, u.member, clock);
    await fresh.run(u.member, "submit");
    await violates(
      t.db
        .insert(approvalSteps)
        .values({
          expenseId: fresh.id,
          round: 1,
          seq: 9,
          isPay: true,
          sourceKind: "role",
          actorId: 1,
        }),
      "approval_steps_one_pay",
    );
  });

  it.each([0, 10 * 1024 * 1024 + 1])(
    "증빙 크기 %s 는 거부",
    async (sizeBytes) => {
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
    },
  );

  it("로그인 아이디는 겹치지 않고 소문자만, 틀린 횟수는 음수가 아니다", async () => {
    const set = (userId: number, values: Partial<typeof users.$inferInsert>) =>
      t.db.update(users).set(values).where(eq(users.id, userId));
    await set(u.member.id, { loginId: "kim.a" });
    await violates(set(u.lead.id, { loginId: "kim.a" }), "users_login_id_unique");
    await violates(set(u.lead.id, { loginId: "Lee" }), "users_login_id_lower");
    await violates(set(u.lead.id, { failedLogins: -1 }), "users_failed_logins_range");
  });

  it("세션은 있는 사람 것만", async () => {
    await violates(
      t.db.insert(sessions).values({
        tokenHash: "h",
        userId: 9999,
        createdAt: clock.now(),
        expiresAt: clock.now(),
      }),
      "sessions_user_id_users_id_fk",
    );
  });

  it("없는 사람은 가리킬 수 없다(FK)", async () => {
    await violates(
      t.db.update(expenses).set({ authorId: 9999 }),
      "expenses_author_id_users_id_fk",
    );
  });
});
