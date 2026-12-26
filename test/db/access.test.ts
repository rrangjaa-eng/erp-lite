import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { roleCapabilities, roles, teams, userRoles, users } from "../../db/schema";
import { capabilitiesOf, loadActor, loginableKeyHolders } from "../../src/flow/access";
import type { Capability } from "../../src/flow/capabilities";
import { openTestDb } from "../helpers/db";

let t: Awaited<ReturnType<typeof openTestDb>>;
let teamId: number;

beforeAll(async () => {
  t = await openTestDb();
});
afterAll(() => t.sql.end());
beforeEach(async () => {
  await t.clear();
  const [team] = await t.db.insert(teams).values({ name: "시험팀" }).returning();
  teamId = team!.id;
});

let made = 0;
const person = async (active = true, login: { loginId?: string; passwordHash?: string } = {}) => {
  made += 1;
  const [row] = await t.db
    .insert(users)
    .values({ name: "사람", teamId, active, loginId: `u${made}`, passwordHash: "-", ...login })
    .returning();
  return row!.id;
};
const give = async (userId: number, ...caps: Capability[]) => {
  made += 1;
  const [role] = await t.db
    .insert(roles)
    .values({ name: `역할${made}` })
    .returning();
  const roleId = role!.id;
  if (caps.length > 0) {
    await t.db.insert(roleCapabilities).values(caps.map((capability) => ({ roleId, capability })));
  }
  await t.db.insert(userRoles).values({ userId, roleId });
};
const capsOf = (userId: number) =>
  t.db.transaction(async (tx) => [...(await capabilitiesOf(tx, userId))].sort());
const keyHolders = () => t.db.transaction(loginableKeyHolders);

describe("capabilitiesOf", () => {
  it("여러 역할의 능력은 합집합", async () => {
    const id = await person();
    await give(id, "pay", "expense.create");
    await give(id, "expense.create", "settings.tax");
    expect(await capsOf(id)).toEqual(["expense.create", "pay", "settings.tax"]);
  });

  it("다른 사람의 역할은 섞이지 않는다", async () => {
    const id = await person();
    await give(await person(), "pay");
    expect(await capsOf(id)).toEqual([]);
  });

  it("비활성이면 능력 없음", async () => {
    const id = await person(false);
    await give(id, "pay");
    expect(await capsOf(id)).toEqual([]);
  });

  it("능력 없는 역할만 있으면 빈 집합", async () => {
    const id = await person();
    await give(id);
    expect(await capsOf(id)).toEqual([]);
  });
});

describe("loginableKeyHolders", () => {
  it("열쇠는 두 능력을 한 사람이 다 가져야 센다", async () => {
    await give(await person(), "settings.roles");
    await give(await person(), "settings.people");
    expect(await keyHolders()).toEqual([]);
  });

  it("역할 둘에 나눠 가져도 한 사람이면 세고, 비활성은 빼고 id 순서", async () => {
    const first = await person();
    const off = await person(false);
    const second = await person();
    await give(second, "settings.roles", "settings.people");
    await give(off, "settings.roles", "settings.people");
    await give(first, "settings.roles");
    await give(first, "settings.people");
    expect(await keyHolders()).toEqual([first, second]);
  });
});

describe("로그인할 수 있는 열쇠 관리자", () => {
  it("아이디나 비밀번호가 없는 사람은 세지 않는다", async () => {
    const noId = await person(true, { loginId: undefined });
    const noPassword = await person(true, { passwordHash: undefined });
    const both = await person();
    for (const id of [noId, noPassword, both]) await give(id, "settings.roles", "settings.people");
    expect(await keyHolders()).toEqual([both]);
  });
});

describe("loadActor", () => {
  it("활성 사용자는 id 와 능력", async () => {
    const id = await person();
    await give(id, "pay");
    expect(await loadActor(t.db, id)).toEqual({ id, caps: new Set(["pay"]) });
  });

  it("능력이 없어도 활성이면 로그인된다", async () => {
    const id = await person();
    expect(await loadActor(t.db, id)).toEqual({ id, caps: new Set() });
  });

  it("없는 사람·비활성은 UNAUTHENTICATED", async () => {
    const off = await person(false);
    for (const id of [off, 999_999]) {
      await expect(loadActor(t.db, id)).rejects.toMatchObject({ code: "UNAUTHENTICATED" });
    }
  });
});
