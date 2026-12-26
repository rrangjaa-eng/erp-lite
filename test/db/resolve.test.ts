import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approvalSteps, expenseRounds, expenses, teams, userRoles, users } from "../../db/schema";
import { stepQualified } from "../../src/flow/qualify";
import { chooseRoute, loadRoutes } from "../../src/flow/routes";
import { readSelfHandling, resolveRoute, type Resolution } from "../../src/flow/resolve";
import {
  deactivate,
  dropCapability,
  insertSubmitted,
  setSelfHandling,
  unassign,
  type PinnedStep,
} from "../helpers/admin";
import { buildCompany, type Ids } from "../helpers/build-company";
import { fixedClock } from "../helpers/clock";
import type { CompanyKey } from "../helpers/companies";
import { openTestDb } from "../helpers/db";

let t: Awaited<ReturnType<typeof openTestDb>>;
let ids: Ids;

beforeAll(async () => {
  t = await openTestDb();
});
afterAll(() => t.sql.end());
beforeEach(() => t.clear());

const build = async (key: CompanyKey) => {
  ids = await buildCompany(t.db, key);
};

/** 그 사람이 공급가 supply 를 낼 때의 결재선. 팀은 지금 팀. */
const resolve = (author: string, teamName: string, supply = 1_200_000) =>
  t.db.transaction(async (tx) => {
    const route = chooseRoute(await loadRoutes(tx, "expense"), {
      teamId: ids.team(teamName),
      supply,
      taxKindId: 1,
      categoryId: 1,
    });
    return resolveRoute(
      tx,
      route,
      { id: ids.user(author), teamId: ids.team(teamName) },
      await readSelfHandling(tx),
    );
  });

/** 「출처:이름」 목록. 지급 단계는 앞에 pay 를 붙인다. */
const line = (resolution: Resolution, names: string[]) => {
  if (!resolution.ok) return resolution.reason;
  const nameOf = new Map(names.map((name) => [ids.user(name), name]));
  return resolution.steps.map(
    (s) => `${s.isPay ? "pay " : ""}${s.source}:${nameOf.get(s.actorId) ?? s.actorId}`,
  );
};

describe("c1", () => {
  const names = ["A", "B", "C", "D", "E"];
  const run = async (author: string, team: string) => line(await resolve(author, team), names);
  beforeEach(() => build("c1"));

  it("B 외주 → 승인 A(디자인 팀장), 지급 A", async () => {
    expect(await run("B", "디자인")).toEqual(["team_lead:A", "pay role:A"]);
  });
  it("A 장비 → 팀장 본인 건너뜀, 대체 승인 E, 지급 pay_fallback E", async () => {
    expect(await run("A", "경영")).toEqual(["backup:E", "pay pay_fallback:E"]);
  });
  it("E 택배 → 승인 A, 지급 A", async () => {
    expect(await run("E", "경영")).toEqual(["team_lead:A", "pay role:A"]);
  });
  it("E 비활성: A 건은 NO_BACKUP", async () => {
    await deactivate(t.db, ids.user("E"));
    expect(await resolve("A", "경영")).toEqual({
      ok: false,
      reason: "NO_BACKUP",
      routeName: "기본",
      seq: null,
    });
  });
  it("E 비활성 + 스위치 켜짐: A 건은 승인·지급 모두 self", async () => {
    await deactivate(t.db, ids.user("E"));
    await setSelfHandling(t.db, true);
    const resolution = await resolve("A", "경영");
    expect(line(resolution, names)).toEqual(["self:A", "pay self:A"]);
    expect(resolution).toMatchObject({ self: { approve: true, pay: true } });
  });
});

describe("c2", () => {
  const names = ["개발1팀장", "개발1팀원", "영업2팀장", "영업2팀원", "F", "G", "H", "P", "Q"];
  const run = async (author: string, team: string, supply: number) =>
    line(await resolve(author, team, supply), names);
  beforeEach(() => build("c2"));

  it.each([
    ["개발1팀원", "개발1", 1_200_000, ["team_lead:개발1팀장", "role:F", "pay role:G"]],
    ["영업2팀원", "영업2", 5_000_000, ["team_lead:영업2팀장", "role:F", "person:P", "pay role:G"]],
    ["G", "재무", 40_000_000, ["team_lead:F", "role:F", "person:Q", "person:P", "pay role:H"]],
    ["F", "재무", 1_200_000, ["backup:Q", "pay role:G"]],
    ["F", "재무", 5_000_000, ["person:P", "pay role:G"]],
    ["P", "경영지원실", 5_000_000, ["role:F", "pay role:G"]],
  ])("%s %s %i", async (author, team, supply, expected) => {
    expect(await run(author, team, supply)).toEqual(expected);
  });

  it("H 비활성: G 본인 건은 꺼짐 NO_PAYER, 켜짐 지급만 self", async () => {
    await deactivate(t.db, ids.user("H"));
    expect(await run("G", "재무", 1_200_000)).toBe("NO_PAYER");
    await setSelfHandling(t.db, true);
    expect(await run("G", "재무", 1_200_000)).toEqual(["team_lead:F", "role:F", "pay self:G"]);
  });
  it("Q 가 빠지면 F 120만은 NO_BACKUP", async () => {
    await deactivate(t.db, ids.user("Q"));
    expect(await run("F", "재무", 1_200_000)).toBe("NO_BACKUP");
  });
});

describe("c3", () => {
  const names = ["K", "L", "직원1"];
  const run = async (author: string) => line(await resolve(author, "전체"), names);
  beforeEach(() => build("c3"));

  it.each([
    ["직원1", ["person:K", "pay role:L"]],
    ["L", ["person:K", "pay pay_fallback:K"]],
    ["K", ["backup:L", "pay role:L"]],
  ])("%s", async (author, expected) => {
    expect(await run(author)).toEqual(expected);
  });

  it("L 비활성: K 건은 꺼짐 NO_BACKUP, 켜짐 승인·지급 self", async () => {
    await deactivate(t.db, ids.user("L"));
    expect(await run("K")).toBe("NO_BACKUP");
    await setSelfHandling(t.db, true);
    expect(await run("K")).toEqual(["self:K", "pay self:K"]);
  });
});

describe("c4", () => {
  beforeEach(() => build("c4"));
  const run = async () => line(await resolve("Z", "전체", 30_000), ["Z"]);

  it("스위치 꺼짐 → NO_BACKUP", async () => {
    expect(await run()).toBe("NO_BACKUP");
  });
  it("스위치 켜짐 → 승인 self · 지급 self", async () => {
    await setSelfHandling(t.db, true);
    expect(await run()).toEqual(["self:Z", "pay self:Z"]);
  });
  it("작성자에게 pay 가 없으면 켜져도 NO_PAYER", async () => {
    await setSelfHandling(t.db, true);
    await dropCapability(t.db, ids.role("관리자"), "pay");
    expect(await run()).toBe("NO_PAYER");
  });
});

describe("설정 오류는 스위치가 켜져도 막힌다", () => {
  it("팀장 없음 → TEAM_LEAD_MISSING, 순서 이름·단계 번호", async () => {
    await build("c4");
    await setSelfHandling(t.db, true);
    await deactivate(t.db, ids.user("Z"));
    expect(await resolve("Z", "전체")).toEqual({
      ok: false,
      reason: "TEAM_LEAD_MISSING",
      routeName: "기본",
      seq: 1,
    });
  });
  it("지정한 사람 비활성 → PERSON_INACTIVE", async () => {
    await build("c3");
    await setSelfHandling(t.db, true);
    await deactivate(t.db, ids.user("K"));
    expect(await resolve("직원1", "전체")).toMatchObject({ reason: "PERSON_INACTIVE", seq: 1 });
  });
  it("승인 역할에 아무도 없음 → ROLE_EMPTY", async () => {
    await build("c2");
    await setSelfHandling(t.db, true);
    await unassign(t.db, ids.user("F"), ids.role("재무검토"));
    expect(await resolve("개발1팀원", "개발1")).toMatchObject({ reason: "ROLE_EMPTY", seq: 2 });
  });
});

it("역할 후보가 여럿이면 id 가장 작은 사람", async () => {
  await build("c2");
  // G 와 H 가 재무담당. 먼저 넣은 G.
  expect(line(await resolve("개발1팀원", "개발1"), ["G", "H"])).toContain("pay role:G");
});

describe("stepQualified", () => {
  const at = fixedClock("2026-12-24T03:00:00Z").now();

  const qualified = async (stepId: number, userId: number) => {
    const [row] = await t.db
      .select({ ok: stepQualified(approvalSteps, expenseRounds, expenses, userId) })
      .from(approvalSteps)
      .innerJoin(expenses, eq(expenses.id, approvalSteps.expenseId))
      .innerJoin(expenseRounds, eq(expenseRounds.expenseId, approvalSteps.expenseId))
      .where(eq(approvalSteps.id, stepId));
    return row!.ok;
  };
  const submitted = async (author: string, team: string, steps: PinnedStep[], self = false) => {
    const made = await insertSubmitted(t.db, {
      authorId: ids.user(author),
      teamId: ids.team(team),
      steps,
      selfHandling: self,
      at,
    });
    return made.stepIds;
  };

  describe("본인 처리(c4)", () => {
    const own = (selfRound = true) => {
      const z = ids.user("Z");
      const steps: PinnedStep[] = [
        { actorId: z, source: "self" },
        { actorId: z, source: "self", isPay: true },
      ];
      return submitted("Z", "전체", steps, selfRound);
    };
    /** pay·backup_approve 를 가진 다른 사람. */
    const addKeeper = async () => {
      const [w] = await t.db
        .insert(users)
        .values({ name: "W", teamId: ids.team("전체") })
        .returning();
      await t.db.insert(userRoles).values({ userId: w!.id, roleId: ids.role("경영관리") });
      return w!.id;
    };
    beforeEach(async () => {
      await build("c4");
      await setSelfHandling(t.db, true);
    });

    it("회차·스위치가 켜지고 다른 사람이 없으면 된다", async () => {
      const [approve, pay] = await own();
      expect(await qualified(approve!, ids.user("Z"))).toBe(true);
      expect(await qualified(pay!, ids.user("Z"))).toBe(true);
    });
    it("스위치를 끄면 안 된다", async () => {
      const [approve, pay] = await own();
      await setSelfHandling(t.db, false);
      expect(await qualified(approve!, ids.user("Z"))).toBe(false);
      expect(await qualified(pay!, ids.user("Z"))).toBe(false);
    });
    it("스위치가 꺼진 채 낸 회차에는 본인 처리 단계를 둘 수 없다", async () => {
      await expect(own(false)).rejects.toThrow();
    });
    it("맡을 다른 사람이 생기면 본인은 안 되고 그 사람이 된다", async () => {
      const [approve, pay] = await own();
      const w = await addKeeper();
      expect(await qualified(approve!, ids.user("Z"))).toBe(false);
      expect(await qualified(pay!, ids.user("Z"))).toBe(false);
      expect(await qualified(approve!, w)).toBe(true);
      expect(await qualified(pay!, w)).toBe(true);
    });
    it("작성자가 pay 를 잃으면 본인 지급은 안 되고 승인은 된다", async () => {
      const [approve, pay] = await own();
      await dropCapability(t.db, ids.role("관리자"), "pay");
      expect(await qualified(approve!, ids.user("Z"))).toBe(true);
      expect(await qualified(pay!, ids.user("Z"))).toBe(false);
    });
  });

  describe("남의 단계(c2)", () => {
    beforeEach(() => build("c2"));
    const chain = () =>
      submitted("개발1팀원", "개발1", [
        { actorId: ids.user("개발1팀장"), source: "team_lead", teamId: ids.team("개발1") },
        { actorId: ids.user("F"), source: "role", roleId: ids.role("재무검토") },
        { actorId: ids.user("G"), source: "role", roleId: ids.role("재무담당"), isPay: true },
      ]);

    it("지금 자리면 되고 남은 안 된다", async () => {
      const [lead, review, pay] = await chain();
      expect(await qualified(lead!, ids.user("개발1팀장"))).toBe(true);
      expect(await qualified(review!, ids.user("F"))).toBe(true);
      expect(await qualified(pay!, ids.user("G"))).toBe(true);
      expect(await qualified(review!, ids.user("G"))).toBe(false);
    });
    it("팀장이 바뀌면·역할을 잃으면·pay 를 잃으면 안 된다", async () => {
      const [lead, review, pay] = await chain();
      await t.db
        .update(teams)
        .set({ leadUserId: ids.user("개발1팀원") })
        .where(eq(teams.id, ids.team("개발1")));
      await unassign(t.db, ids.user("F"), ids.role("재무검토"));
      await dropCapability(t.db, ids.role("재무담당"), "pay");
      expect(await qualified(lead!, ids.user("개발1팀장"))).toBe(false);
      expect(await qualified(review!, ids.user("F"))).toBe(false);
      expect(await qualified(pay!, ids.user("G"))).toBe(false);
    });
    it("비활성이면 안 된다", async () => {
      const [lead] = await chain();
      await deactivate(t.db, ids.user("개발1팀장"));
      expect(await qualified(lead!, ids.user("개발1팀장"))).toBe(false);
    });
  });
});
