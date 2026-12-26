import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { systemClock, todayKst } from "../../src/time";
import { openTestDb, DATABASE_URL } from "../helpers/db";
import { sample, expectedFor } from "../helpers/flow";

const jar = new Map<string, string>();
const setOptions: unknown[] = [];
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    set: (name: string, value: string, options: unknown) => {
      jar.set(name, value);
      setOptions.push(options);
    },
  }),
}));

let t: Awaited<ReturnType<typeof openTestDb>>;
let u: Awaited<ReturnType<typeof t.reset>>;

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", DATABASE_URL);
  t = await openTestDb();
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await t.sql.end();
});
beforeEach(async () => {
  u = await t.reset();
  jar.clear();
  vi.stubEnv("DEV_LOGIN", "1");
});

const load = () => import("../../src/flow/action");

describe("서버 행동", () => {
  it("로그인하지 않으면 UNAUTHENTICATED", async () => {
    const a = await load();
    expect(await a.createExpenseAction(sample)).toEqual({ ok: false, code: "UNAUTHENTICATED" });
  });

  it("DEV_LOGIN=1 이 아니면 개발용 로그인과 쿠키가 모두 안 통한다", async () => {
    const a = await load();
    jar.set("dev_user_id", String(u.member.id));
    vi.stubEnv("DEV_LOGIN", "");
    expect(await a.devLoginAction({ userId: u.member.id })).toMatchObject({
      code: "UNAUTHENTICATED",
    });
    expect(await a.createExpenseAction(sample)).toMatchObject({ code: "UNAUTHENTICATED" });
  });

  it("로그인 → 작성 → 제출, 잘못된 입력은 칸 이름과 함께", async () => {
    const a = await load();
    expect(await a.devLoginAction({ userId: u.member.id })).toEqual({ ok: true, data: null });
    expect(setOptions.at(-1)).toEqual({ httpOnly: true, sameSite: "lax", path: "/" });
    expect(await a.createExpenseAction({ ...sample, supplyKrw: "" })).toEqual({
      ok: false,
      code: "INVALID_INPUT",
      field: "supplyKrw",
    });
    const made = await a.createExpenseAction(sample);
    if (!made.ok) throw new Error(made.code);
    const ref = { expenseId: made.data.id, version: made.data.version };
    expect(await a.submitAction(ref)).toMatchObject({ ok: true });
    expect(await a.submitAction(ref)).toEqual({ ok: false, code: "CONFLICT" });
  });

  it("여러 건 지급·계좌 보기 서버 행동", async () => {
    const a = await load();
    const login = (userId: number) => a.devLoginAction({ userId });
    await login(u.member.id);
    const made = await a.createExpenseAction(sample);
    if (!made.ok) throw new Error(made.code);
    const expenseId = made.data.id;
    const sent = await a.submitAction({ expenseId, version: made.data.version });
    if (!sent.ok) throw new Error(sent.code);
    expect(await a.revealAccountAction({ expenseId })).toMatchObject({
      data: { accountNo: sample.payeeAccountNo },
    });
    await login(u.lead.id);
    expect(await a.revealAccountAction({ expenseId })).toEqual({ ok: false, code: "FORBIDDEN" });
    const first = await a.approveAction({ expenseId, version: sent.data.version });
    if (!first.ok) throw new Error(first.code);
    await login(u.officer.id);
    const second = await a.approveAction({ expenseId, version: first.data.version });
    if (!second.ok) throw new Error(second.code);

    const payDate = todayKst(systemClock);
    const expected = await expectedFor(t.db, expenseId, payDate);
    const items = [{ expenseId, version: second.data.version, expected }];
    // 지급 능력이 없으면 대상을 읽기 전에 막는다.
    await login(u.member.id);
    for (const done of [
      a.payManyAction({ items, payDate }),
      a.payAction({ expenseId: 999_999, version: 1, payDate, expected }),
      a.payPreviewAction({ expenseIds: [999_999], payDate }),
    ]) {
      expect(await done).toEqual({ ok: false, code: "FORBIDDEN" });
    }
    await login(u.officer.id);
    expect(await a.payPreviewAction({ expenseIds: [expenseId], payDate })).toMatchObject({
      data: [{ expenseId, ok: true, expected }],
    });
    expect(await a.payManyAction({ items, payDate: "" })).toMatchObject({ field: "payDate" });
    // 서버 행동은 진짜 시계를 쓴다. 제출도 같은 시계라 오늘 지급은 항상 범위 안이다.
    const paid = await a.payManyAction({ items, payDate });
    expect(paid).toMatchObject({ ok: true, data: [{ expenseId, ok: true }] });
  });

  it("없는 사용자로는 로그인할 수 없다", async () => {
    const a = await load();
    expect(await a.devLoginAction({ userId: 9999 })).toMatchObject({ code: "UNAUTHENTICATED" });
  });
});

describe("담당 넘기기 행동", () => {
  it("지급·관리 권한이 없으면 지급 취소·미리보기는 대상이 무엇이든 FORBIDDEN", async () => {
    const a = await load();
    jar.set("dev_user_id", String(u.member.id));
    const denied = { ok: false, code: "FORBIDDEN" };
    expect(await a.cancelPaymentAction({ expenseId: 999, version: 1, reason: "x" })).toEqual(denied);
    expect(await a.payPreviewAction({ expenseIds: [999], payDate: "2026-12-01" })).toEqual(denied);
  });

  it("지출 관리 권한이 없으면 대상이 무엇이든 FORBIDDEN", async () => {
    const a = await load();
    await a.devLoginAction({ userId: u.lead.id });
    expect(await a.reassignAction({ expenseId: 999, version: 1, toUserId: u.officer.id })).toEqual({
      ok: false,
      code: "FORBIDDEN",
    });
  });
});

describe("내기·돌려보내기 행동", () => {
  const denied = { ok: false, code: "FORBIDDEN" };

  /** 없는 건, 옛 version, 지금 version — 대상의 상태가 달라도 답이 같아야 한다. */
  const targets = (expenseId: number) => [
    { expenseId: 999_999, version: 1 },
    { expenseId, version: 999 },
    { expenseId, version: 1 },
  ];

  const draft = async () => {
    const a = await load();
    await a.devLoginAction({ userId: u.member.id });
    const made = await a.createExpenseAction(sample);
    if (!made.ok) throw new Error(made.code);
    return { a, expenseId: made.data.id };
  };

  it("작성 능력이 없으면 내기는 대상이 무엇이든 FORBIDDEN", async () => {
    const { a, expenseId } = await draft();
    await t.sql`delete from role_capabilities where capability = 'expense.create'`;
    for (const ref of targets(expenseId)) expect(await a.submitAction(ref)).toEqual(denied);
  });

  it("지급·지출 관리 권한이 없으면 돌려보내기는 대상이 무엇이든 FORBIDDEN", async () => {
    const { a, expenseId } = await draft();
    for (const ref of targets(expenseId)) {
      expect(await a.sendBackAction({ ...ref, reason: "x" })).toEqual(denied);
    }
  });
});
