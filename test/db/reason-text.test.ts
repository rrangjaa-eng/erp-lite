import { and, eq } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approvalEvents, approvalSteps, payments } from "../../db/schema";
import { hasText } from "../../src/flow/input";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { approveAll, draft } from "../helpers/flow";
import { BLANK_SAMPLES, TEXT_SAMPLES } from "../helpers/blank";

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

const violates = async (query: PromiseLike<unknown>, constraint: string) => {
  await expect(query).rejects.toMatchObject({ cause: { constraint_name: constraint } });
};

async function submitted() {
  const e = await draft(t.db, u.member, clock);
  await e.run(u.member, "submit");
  return e;
}

/** 이번 회차의 지금 단계(승인 또는 지급)에 직접 INSERT 하는 결재 기록. */
async function event(expenseId: number, isPay: boolean, kind: "rejected" | "sent_back", comment: string | null) {
  const [step] = await t.db
    .select()
    .from(approvalSteps)
    .where(and(eq(approvalSteps.expenseId, expenseId), eq(approvalSteps.isPay, isPay)))
    .orderBy(approvalSteps.seq);
  return t.db
    .insert(approvalEvents)
    .values({ stepId: step!.id, kind, actorId: step!.actorId, comment, at: clock.now() });
}

describe("사유의 빈 값 규칙은 DB 와 앱이 하나다", () => {
  it("has_text 와 hasText 는 BMP 의 모든 글자에서 같은 답을 낸다", async () => {
    const rows = await t.db.execute<{ code: number }>(
      sql`select c as code from generate_series(1, 65535) c
          where c not between 55296 and 57343 and not has_text(chr(c))`,
    );
    const app: number[] = [];
    for (let c = 1; c <= 65535; c++) {
      if (c >= 0xd800 && c <= 0xdfff) continue;
      if (!hasText(String.fromCharCode(c))) app.push(c);
    }
    expect(rows.map((r) => r.code)).toEqual(app);
  });

  it.each(BLANK_SAMPLES)("공백뿐인 반려 사유 %j 는 직접 INSERT 해도 거부한다", async (blank) => {
    const e = await submitted();
    await violates(event(e.id, false, "rejected", blank), "approval_events_reason");
  });

  it.each(BLANK_SAMPLES)("공백뿐인 돌려보내기 사유 %j 는 거부한다", async (blank) => {
    const e = await submitted();
    await approveAll(t.db, e);
    await violates(event(e.id, true, "sent_back", blank), "approval_events_reason");
  });

  it.each(BLANK_SAMPLES)("공백뿐인 지급 취소 사유 %j 는 거부한다", async (blank) => {
    const e = await submitted();
    await approveAll(t.db, e);
    await e.run(u.officer, "pay");
    await violates(
      t.db
        .update(payments)
        .set({ cancelledAt: clock.now(), cancelledBy: u.officer.id, cancelReason: blank }),
      "payments_cancel_reason",
    );
  });

  it.each(TEXT_SAMPLES)("글자가 있는 사유 %j 는 받는다", async (reason) => {
    const e = await submitted();
    await event(e.id, false, "rejected", reason);
  });

  it("사유 없는(NULL) 반려는 거부한다", async () => {
    const e = await submitted();
    await violates(event(e.id, false, "rejected", null), "approval_events_reason");
  });
});
