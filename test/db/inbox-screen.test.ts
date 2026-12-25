import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { frameData } from "../../src/flow/frame";
import { inboxDetail, inboxList } from "../../src/flow/inbox-screen";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { approveAll, draft } from "../helpers/flow";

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
const list = (who: Who) => t.db.transaction((tx) => inboxList(tx, who));
const detail = (who: Who, expenseId: number) =>
  t.db.transaction((tx) => inboxDetail(tx, who, expenseId));
const menus = async (who: Who) => (await t.db.transaction((tx) => frameData(tx, who))).menus;

async function submitted() {
  const e = await draft(t.db, u.member, clock);
  await e.run(u.member, "submit");
  return e;
}

describe("결재함 목록", () => {
  it("지금 내 차례인 건만, 저장된 금액과 결재 줄로", async () => {
    const e = await submitted();
    await draft(t.db, u.member, clock);

    expect(await list(u.lead)).toMatchObject([
      {
        id: e.id,
        turn: "approve",
        title: "강의료",
        authorName: "팀원",
        payeeName: "홍길동",
        method: "withholding",
        payable: 967_000,
        submittedOn: "2026-12-24",
        steps: [{ label: "팀장", current: true }, { label: "경영관리" }, { label: "지급" }],
      },
    ]);
    expect(await list(u.officer)).toEqual([]);
    expect(await list(u.member)).toEqual([]);
  });

  it("승인이 끝난 건은 지급 담당에게 돌려보낼 것으로 남는다", async () => {
    const e = await submitted();
    await approveAll(t.db, e);

    expect(await list(u.officer)).toMatchObject([{ id: e.id, turn: "send_back" }]);
    expect(await list(u.lead)).toEqual([]);
  });
});

describe("결재함 상세", () => {
  it("계좌는 가리고, 할 수 있는 결정과 지난 회차 기록을 준다", async () => {
    const e = await submitted();
    await e.run(u.lead, "reject", { comment: "증빙이 흐려요" });
    await e.run(u.member, "submit");

    const found = await detail(u.lead, e.id);
    expect(found).toMatchObject({
      id: e.id,
      version: e.version,
      account: "국민은행 ***4821",
      authorName: "팀원",
      teamName: "사업팀",
      payable: 967_000,
      actions: ["approve", "reject"],
      candidates: [],
    });
    expect(found.formula).toContain("967,000");
    expect(found.history.map((r) => r.round)).toEqual([1, 2]);
    expect(found.history[0]!.entries).toMatchObject([
      { text: "제출 · 팀원", reason: null },
      { text: "반려 · 팀장 팀장", reason: "증빙이 흐려요" },
    ]);
  });

  it("넘기기는 지출 관리 권한이 있을 때만, 받을 수 있는 사람과 함께", async () => {
    const e = await submitted();
    expect((await detail(u.lead, e.id)).candidates).toEqual([]);

    const seen = await detail(u.admin, e.id);
    expect(seen.actions).toContain("reassign");
    expect(seen.candidates.map((c) => c.id)).toContain(u.officer.id);
    // 작성자에게는 넘기지 못한다.
    expect(seen.candidates.map((c) => c.id)).not.toContain(u.member.id);
  });

  it("볼 수 없는 건은 없는 것과 같다", async () => {
    const e = await submitted();
    await expect(detail(u.other, e.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("결재함 메뉴", () => {
  it("결재 줄에 올라 본 사람에게만 있다", async () => {
    expect((await menus(u.lead)).inbox).toBe(false);
    await submitted();
    expect((await menus(u.lead)).inbox).toBe(true);
    expect((await menus(u.member)).inbox).toBe(false);
  });
});
