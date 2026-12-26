/** 목록은 LIST_ROW_LIMIT 에서 잘라도, 건수·합계·순서는 모든 줄에서 셈한다. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { myExpenses } from "../../src/flow/expense-screen";
import { inboxList, inboxScreen } from "../../src/flow/inbox-screen";
import { payScreen } from "../../src/flow/pay-screen";
import { payQueue } from "../../src/flow/queries";
import { LIST_ROW_LIMIT } from "../../src/limits";
import { won } from "../../src/money";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { approveAll, draft, KIND, sample } from "../helpers/flow";

const clock = fixedClock("2026-12-24T03:00:00Z");
const OVER = LIST_ROW_LIMIT + 1;
const TOTAL = String(OVER * 10_000);
const SLOW = 120_000;

let t: Awaited<ReturnType<typeof openTestDb>>;
let u: Awaited<ReturnType<typeof t.reset>>;

beforeAll(async () => {
  t = await openTestDb();
});
afterAll(async () => {
  await t.sql.end();
});
beforeEach(async () => {
  u = await t.reset();
});

/** 1만 원(세금 없음) 지출결의를 OVER 건 낸다. 만든 순서대로 돌려준다. */
async function submitMany() {
  const data = { ...sample, supplyKrw: won(10_000), taxKindId: KIND.none };
  const made = [];
  for (let i = 0; i < OVER; i++) {
    const e = await draft(t.db, u.member, clock, data);
    await e.run(u.member, "submit");
    made.push(e);
  }
  return made;
}

describe("행 수 상한을 넘는 목록", () => {
  it(
    "결재함은 먼저 낸 것부터 보이고, 내 차례 건수·합계는 전부다",
    async () => {
      const made = await submitMany();
      const rows = await t.db.transaction((tx) => inboxList(tx, u.lead));
      expect(rows.map((r) => r.id)).toEqual(made.slice(0, LIST_ROW_LIMIT).map((e) => e.id));
      const screen = await t.db.transaction((tx) => inboxScreen(tx, u.lead));
      expect(screen.mine).toEqual({ count: OVER, total: TOTAL });
    },
    SLOW,
  );

  it(
    "지급 화면과 내 지출결의의 건수·합계는 상한과 상관없다",
    async () => {
      // 가장 먼저 낸 결재 중인 건은 목록(새 것부터)에서는 밀려나지만 건수에는 남는다.
      const oldest = await draft(t.db, u.member, clock);
      await oldest.run(u.member, "submit");
      const made = await submitMany();
      for (const e of made) await approveAll(t.db, e);

      const queue = await t.db.transaction((tx) => payQueue(tx, u.officer));
      expect(queue.items).toHaveLength(LIST_ROW_LIMIT);
      expect(queue.count).toBe(OVER);
      expect(queue.summary).toMatchObject({ supply: TOTAL, payable: TOTAL });
      const before = await t.db.transaction((tx) => payScreen(tx, u.officer, clock));
      expect(before.counts).toEqual({ queue: OVER, paid: 0 });

      for (const e of made) await e.run(u.officer, "pay");

      const after = await t.db.transaction((tx) => payScreen(tx, u.officer, clock));
      expect(after.counts).toEqual({ queue: 0, paid: OVER });
      const mine = await t.db.transaction((tx) => myExpenses(tx, u.member, clock));
      expect(mine.items).toHaveLength(LIST_ROW_LIMIT);
      expect(mine.paid).toEqual({ count: OVER, thisMonth: OVER, total: TOTAL });
      expect(mine).toMatchObject({ going: 1, returned: 0 });
    },
    SLOW,
  );
});
