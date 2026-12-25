import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { users } from "../../db/schema";
import { frameData } from "../../src/flow/frame";
import { openTestDb } from "../helpers/db";

let t: Awaited<ReturnType<typeof openTestDb>>;
let c: Awaited<ReturnType<typeof t.reset>>;

beforeAll(async () => {
  t = await openTestDb();
  c = await t.reset();
});
afterAll(() => t.sql.end());

const frame = (actor: typeof c.admin) => t.db.transaction((tx) => frameData(tx, actor));

describe("앱 틀", () => {
  it("로그인한 사람의 이름·팀과, 열 수 있는 메뉴", async () => {
    expect(await frame(c.admin)).toEqual({
      userName: "관리자",
      teamName: "경영관리팀",
      menus: { expenses: true, inbox: false, pay: true, settings: true },
    });
  });

  it("열 수 있는 설정 화면이 없으면 설정 메뉴가 없다", async () => {
    expect((await frame(c.member)).menus).toEqual({ expenses: true, inbox: false, pay: false, settings: false });
  });

  it("「막힌 곳」만 볼 수 있어도 설정 메뉴가 있다", async () => {
    const taxOnly = { id: c.member.id, caps: new Set(["settings.tax"] as const) };
    expect((await frame(taxOnly)).menus).toEqual({ expenses: false, inbox: false, pay: false, settings: true });
  });

  it("지급 메뉴는 지급 권한이 있는 사람만", async () => {
    expect((await frame(c.officer)).menus.pay).toBe(true);
    expect((await frame(c.lead)).menus.pay).toBe(false);
  });

  it("다른 사람으로 바꿔도 그 사람 것만", async () => {
    await t.db.update(users).set({ name: "새 이름" }).where(eq(users.id, c.member.id));
    expect(await frame(c.member)).toMatchObject({ userName: "새 이름", teamName: "사업팀" });
  });
});
