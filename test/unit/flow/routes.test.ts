import { describe, expect, it } from "vitest";
import type { RouteDef, RouteIssue, RouteQuery, StepDef } from "../../../src/flow/route-types";
import { chooseRoute, validateRoutes, type RouteRefs } from "../../../src/flow/routes";
import { MAX_WON } from "../../../src/limits";
import { COMPANIES, refsOf, routesOf, type CompanyKey } from "../../helpers/companies";

const query: RouteQuery = { teamId: 1, supply: 100, taxKindId: 1, categoryId: 1 };

const base = routesOf("c1")[0]!;
const route = (over: Partial<RouteDef> = {}): RouteDef => ({ ...base, ...over });
const conditional = (over: Partial<RouteDef> = {}) =>
  route({ id: 2, name: "조건", priority: 1, ...over });

describe("chooseRoute", () => {
  const c2 = routesOf("c2");
  it.each([
    [0, "기본"],
    [2_999_999, "기본"],
    [3_000_000, "3백만 이상"],
    [29_999_999, "3백만 이상"],
    [30_000_000, "3천만 이상"],
    [MAX_WON, "3천만 이상"],
  ])("c2 공급가 %i → %s", (supply, name) => {
    expect(chooseRoute(c2, { ...query, supply }).name).toBe(name);
  });

  it("보관된 조건 순서는 고르지 않는다", () => {
    const routes = [route(), conditional({ archived: true })];
    expect(chooseRoute(routes, query).name).toBe("기본");
  });

  it("'미만'은 그 값을 빼고 고른다", () => {
    const routes = [route(), conditional({ maxSupply: 100 })];
    expect(chooseRoute(routes, { ...query, supply: 99 }).name).toBe("조건");
    expect(chooseRoute(routes, { ...query, supply: 100 }).name).toBe("기본");
  });

  it("팀·세금 종류·비목 조건은 모두 맞아야 고른다", () => {
    const routes = [
      route(),
      conditional({ teamIds: [1, 2], taxKindIds: [3], categoryIds: [4] }),
    ];
    const hit = { teamId: 2, supply: 100, taxKindId: 3, categoryId: 4 };
    expect(chooseRoute(routes, hit).name).toBe("조건");
    for (const miss of [{ teamId: 9 }, { taxKindId: 9 }, { categoryId: 9 }]) {
      expect(chooseRoute(routes, { ...hit, ...miss }).name).toBe("기본");
    }
  });

  it("목록 순서와 상관없이 우선순위가 작은 것부터", () => {
    const routes = [conditional({ id: 3, name: "뒤", priority: 5 }), route(), conditional()];
    expect(chooseRoute(routes, query).name).toBe("조건");
  });

  it("기본이 없으면 SETTING_INVALID", () => {
    expect(() => chooseRoute([], query)).toThrow(
      expect.objectContaining({ code: "SETTING_INVALID", field: "approval_routes" }),
    );
  });
});

const refs = refsOf("c1");
const [leadStep, payStep] = base.steps as [StepDef, StepDef];
const errorsOf = (issues: RouteIssue[]) => issues.filter((i) => i.code !== "SHADOWED");
const found = (routes: RouteDef[], over: Partial<RouteRefs> = {}) =>
  errorsOf(validateRoutes(routes, { ...refs, ...over })).map((i) => [i.code, i.message]);

describe("validateRoutes", () => {
  it.each(Object.keys(COMPANIES) as CompanyKey[])("증명표 %s 는 문제 없음", (key) => {
    expect(validateRoutes(routesOf(key), refsOf(key))).toEqual([]);
  });

  const RANGE = "'이상'이 '미만'보다 작아야 해요.";
  const PAY = "지급 단계는 하나, 맨 끝에 있어야 해요.";
  const DEAD = "지워졌거나 쓸 수 없는 대상이 있어요.";

  it.each<[string, RouteIssue["code"], string, RouteDef[]]>([
    ["기본 없음", "NO_DEFAULT", "기본 결재 순서가 하나 있어야 해요.", [conditional()]],
    [
      "보관된 기본만 있음",
      "NO_DEFAULT",
      "기본 결재 순서가 하나 있어야 해요.",
      [route({ archived: true })],
    ],
    ["기본 둘", "NO_DEFAULT", "기본 결재 순서가 하나 있어야 해요.", [route(), route({ id: 2 })]],
    [
      "기본에 조건",
      "NO_DEFAULT",
      "기본 결재 순서에는 조건을 둘 수 없어요.",
      [route({ teamIds: [1] })],
    ],
    [
      "우선순위 2 두 개",
      "PRIORITY_DUP",
      "우선순위 2가 겹쳐요.",
      [route(), conditional({ priority: 2 }), conditional({ id: 3, priority: 2 })],
    ],
    [
      "우선순위 3 두 개",
      "PRIORITY_DUP",
      "우선순위 3이 겹쳐요.",
      [route(), conditional({ priority: 3 }), conditional({ id: 3, priority: 3 })],
    ],
    [
      "승인 단계 0개",
      "NO_APPROVAL_STEP",
      "승인 단계가 하나 이상 있어야 해요.",
      [route({ steps: [{ ...payStep, seq: 1 }] })],
    ],
    ["지급 단계 없음", "PAY_STEP", PAY, [route({ steps: [leadStep] })]],
    [
      "지급 단계가 앞",
      "PAY_STEP",
      PAY,
      [route({ steps: [{ ...payStep, seq: 1 }, { ...leadStep, seq: 2 }] })],
    ],
    [
      "지급 단계 둘",
      "PAY_STEP",
      PAY,
      [route({ steps: [leadStep, payStep, { ...payStep, seq: 3 }] })],
    ],
    [
      "지급 role 에 pay 없음",
      "PAY_CAP_MISSING",
      "이 역할에는 '지급' 능력이 없어요.",
      [route({ steps: [leadStep, { ...payStep, roleId: 2 }] })],
    ],
    [
      "지급 person 에 pay 없음",
      "PAY_CAP_MISSING",
      "이 사람에게는 '지급' 능력이 없어요.",
      [route({ steps: [leadStep, { ...payStep, kind: "person", roleId: null, userId: 2 }] })],
    ],
    ["min 5 max 5", "SUPPLY_RANGE", RANGE, [route(), conditional({ minSupply: 5, maxSupply: 5 })]],
    ["min -1", "SUPPLY_RANGE", RANGE, [route(), conditional({ minSupply: -1 })]],
    [
      "max MAX_WON+1",
      "SUPPLY_RANGE",
      RANGE,
      [route(), conditional({ maxSupply: MAX_WON + 1 })],
    ],
    ["max 0", "SUPPLY_RANGE", RANGE, [route(), conditional({ maxSupply: 0 })]],
    ["min 1.5", "SUPPLY_RANGE", RANGE, [route(), conditional({ minSupply: 1.5 })]],
    ["없는 팀", "REF_DEAD", DEAD, [route(), conditional({ teamIds: [99] })]],
    ["없는 세금 종류", "REF_DEAD", DEAD, [route(), conditional({ taxKindIds: [99] })]],
    ["없는 비목", "REF_DEAD", DEAD, [route(), conditional({ categoryIds: [99] })]],
    ["없는 역할", "REF_DEAD", DEAD, [route({ steps: [{ ...leadStep, kind: "role", roleId: 99 }, payStep] })]],
  ])("%s", (_, code, message, routes) => {
    expect(found(routes)).toEqual([[code, message]]);
  });

  it("비활성 person 은 REF_DEAD", () => {
    const step: StepDef = { ...leadStep, kind: "person", userId: 2 };
    const users = new Map(refs.users).set(2, { active: false, caps: new Set() });
    expect(found([route({ steps: [step, payStep] })], { users })).toEqual([["REF_DEAD", DEAD]]);
  });

  it("보관된 순서는 검사하지 않는다", () => {
    expect(found([route(), conditional({ archived: true, teamIds: [99] })])).toEqual([]);
  });

  const shadowed = (first: Partial<RouteDef>, second: Partial<RouteDef>) =>
    validateRoutes(
      [route(), conditional(first), conditional({ id: 3, priority: 2, ...second })],
      refs,
    )
      .filter((i) => i.code === "SHADOWED")
      .map((i) => i.routeId);

  it.each<[string, Partial<RouteDef>, Partial<RouteDef>]>([
    ["같은 조건", { minSupply: 10 }, { minSupply: 10 }],
    ["더 넓은 구간", { minSupply: 10 }, { minSupply: 20, maxSupply: 30 }],
    ["0 이상은 조건 없음과 같음", { minSupply: 0 }, {}],
    ["조건 없음이 팀 조건을 덮음", {}, { teamIds: [1] }],
    ["팀 목록을 포함", { teamIds: [1, 2] }, { teamIds: [2] }],
  ])("가려진 순서는 경고: %s", (_, first, second) => {
    expect(shadowed(first, second)).toEqual([3]);
  });

  it.each<[string, Partial<RouteDef>, Partial<RouteDef>]>([
    ["구간이 더 좁음", { minSupply: 20 }, { minSupply: 10 }],
    ["위가 열려 있음", { maxSupply: 50 }, {}],
    ["팀이 더 적음", { teamIds: [1] }, { teamIds: [1, 2] }],
    ["뒤 순서가 무엇이든", { categoryIds: [1] }, {}],
  ])("덮이지 않으면 경고 없음: %s", (_, first, second) => {
    expect(shadowed(first, second)).toEqual([]);
  });
});
