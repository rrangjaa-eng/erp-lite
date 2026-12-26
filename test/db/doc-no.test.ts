import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { expenses } from "../../db/schema";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { draft } from "../helpers/flow";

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

const make = (at = clock) => draft(t.db, u.member, at);
const docNoOf = async (id: number) =>
  (await t.db.select().from(expenses).where(eq(expenses.id, id)))[0]!.docNo;

async function submitted(at = clock) {
  const e = await make(at);
  await e.run(u.member, "submit");
  return e;
}

describe("문서 번호", () => {
  it("처음 제출 때 EX-26-0001, 다음 건 EX-26-0002", async () => {
    const first = await make();
    expect(await docNoOf(first.id)).toBeNull();
    await first.run(u.member, "submit");
    const second = await submitted();
    expect(await docNoOf(first.id)).toBe("EX-26-0001");
    expect(await docNoOf(second.id)).toBe("EX-26-0002");
  });

  it("회수·반려 뒤 다시 내도 같은 번호", async () => {
    const e = await submitted();
    await e.run(u.member, "withdraw");
    await e.run(u.member, "submit");
    await e.run(u.lead, "reject", { comment: "증빙 확인" });
    await e.run(u.member, "submit");
    expect(await docNoOf(e.id)).toBe("EX-26-0001");
    expect(await docNoOf((await submitted()).id)).toBe("EX-26-0002");
  });

  it("한 번도 안 낸 초안을 지워도 번호가 비지 않는다", async () => {
    const gone = await make();
    await gone.run(u.member, "delete");
    expect(await docNoOf((await submitted()).id)).toBe("EX-26-0001");
  });

  it("KST 1월 1일 0시(UTC 12/31 15:00)부터 새 해 번호", async () => {
    const before = await submitted(fixedClock("2026-12-31T14:59:59Z"));
    const after = await submitted(fixedClock("2026-12-31T15:00:00Z"));
    expect(await docNoOf(before.id)).toBe("EX-26-0001");
    expect(await docNoOf(after.id)).toBe("EX-27-0001");
  });

  it("동시에 다섯 건을 내도 번호가 겹치지 않는다", async () => {
    const drafts = [await make(), await make(), await make(), await make(), await make()];
    await Promise.all(drafts.map((e) => e.run(u.member, "submit")));
    const numbers = await Promise.all(drafts.map((e) => docNoOf(e.id)));
    expect(new Set(numbers).size).toBe(5);
    expect(numbers.toSorted().at(-1)).toBe("EX-26-0005");
  });

  it.each([
    ["round 0 인데 번호가 있음", { docNo: "EX-26-0009" }],
    ["round>0 인데 번호가 없음", { round: 1 }],
  ])("%s → DB 가 거부", async (_name, patch) => {
    const e = await make();
    await expect(
      t.db.update(expenses).set(patch).where(eq(expenses.id, e.id)),
    ).rejects.toMatchObject({ cause: { constraint_name: "expenses_doc_no_with_round" } });
  });

  it("9999 다음은 EX-26-10000 이고 그다음 번호도 맞다", async () => {
    const old = await make();
    await t.db
      .update(expenses)
      .set({ round: 1, docNo: "EX-26-9999" })
      .where(eq(expenses.id, old.id));
    expect(await docNoOf((await submitted()).id)).toBe("EX-26-10000");
    expect(await docNoOf((await submitted()).id)).toBe("EX-26-10001");
  });
});
