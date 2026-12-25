import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { payScreen } from "../../src/flow/pay-screen";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { approveAll, draft, sample } from "../helpers/flow";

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

type Who = typeof u.member;
const screen = (who: Who) => t.db.transaction((tx) => payScreen(tx, who, clock));

async function approved(payeeBank = "국민은행") {
  const e = await draft(t.db, u.member, clock, { ...sample, payeeBank });
  await e.run(u.member, "submit");
  await approveAll(t.db, e);
  return e;
}

describe("지급 화면", () => {
  it("지급할 것은 은행 순, 저장된 금액과 가린 계좌, 화면의 지급일은 오늘", async () => {
    const kb = await approved();
    const hana = await approved("하나은행");

    const found = await screen(u.officer);
    expect(found.today).toBe("2026-12-24");
    expect(found.queue).toMatchObject([
      {
        id: kb.id,
        version: kb.version,
        title: "강의료",
        payeeName: "홍길동",
        bank: "국민은행",
        account: "***4821",
        supplyKrw: 1_000_000,
        vat: 0,
        withholding: 33_000,
        companyBorne: 0,
        payable: 967_000,
      },
      { id: hana.id, bank: "하나은행" },
    ]);
    expect(found.queue[0]!.docNo).toBeTruthy();
    expect(found.queue[0]!.formula).toBeTruthy();
    expect(found.paid).toEqual([]);
  });

  it("지급한 건은 취소할 수 있는 목록으로 옮겨 가고, 취소하면 돌아온다", async () => {
    const e = await approved();
    await e.run(u.officer, "pay");

    let found = await screen(u.officer);
    expect(found.queue).toEqual([]);
    expect(found.paid).toMatchObject([
      { id: e.id, version: e.version, payable: 967_000, payDate: "2026-12-24", account: "***4821" },
    ]);

    await e.run(u.officer, "cancel_payment", { reason: "계좌 오류" });
    found = await screen(u.officer);
    expect(found.queue).toMatchObject([{ id: e.id }]);
    expect(found.paid).toEqual([]);
  });

  it("지급 권한이 없으면 읽기 전에 FORBIDDEN", async () => {
    await approved();
    for (const who of [u.member, u.lead]) {
      await expect(screen(who)).rejects.toMatchObject({ code: "FORBIDDEN" });
    }
  });
});
