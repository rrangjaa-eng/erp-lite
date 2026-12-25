/** 설정 §10 증명표의 가상 회사 4곳. 사람은 목록 순서가 곧 id 순서다. */
import { CAPABILITY_KEYS, SETTINGS_CAPS, type Capability } from "../../src/flow/capabilities";
import type { AssigneeKind, RouteDef } from "../../src/flow/route-types";
import type { RouteRefs } from "../../src/flow/routes";
import type { TaxRule } from "../../src/money/tax";

type StepSpec = { kind: AssigneeKind; role?: string; person?: string; isPay?: boolean };

export type Company = {
  teams: { name: string; lead: string | null }[];
  people: { name: string; team: string; roles: string[] }[];
  roles: { name: string; caps: readonly Capability[] }[];
  routes: { name: string; priority: number | null; minSupply?: number; steps: StepSpec[] }[];
  taxKinds: { name: string; method: TaxRule }[];
  categories: string[];
  selfHandling: boolean;
};

const lead: StepSpec = { kind: "team_lead" };
const role = (name: string): StepSpec => ({ kind: "role", role: name });
const person = (name: string): StepSpec => ({ kind: "person", person: name });
const pay = (step: StepSpec): StepSpec => ({ ...step, isPay: true });

const CREATE: readonly Capability[] = ["expense.create"];
const MONEY: readonly Capability[] = [
  "expense.create",
  "expense.view_all",
  "expense.view_account",
  "pay",
  "expense.backup_approve",
];
const admin = { name: "관리자", caps: CAPABILITY_KEYS };
const staff = { name: "직원", caps: CREATE };

const starterTaxKinds: Company["taxKinds"] = [
  { name: "세금 없음", method: "none" },
  { name: "부가세 10%", method: "vat_added" },
  { name: "사업소득 3.3%", method: "withholding" },
  { name: "기타소득 8.8%", method: "withholding" },
  { name: "회사 대납 22%", method: "company_borne" },
];

const members = (team: string, names: string[], roles: string[] = ["직원"]) =>
  names.map((name) => ({ name, team, roles }));

const plainTeams = ["영업1", "영업2", "개발1", "개발2", "디자인", "마케팅", "CS", "인사"];

const c1: Company = {
  teams: [
    { name: "경영", lead: "A" },
    { name: "디자인", lead: "A" },
  ],
  people: [
    { name: "A", team: "경영", roles: ["관리자"] },
    ...members("디자인", ["B", "C", "D"]),
    { name: "E", team: "경영", roles: ["직원", "경영지원"] },
  ],
  roles: [admin, staff, { name: "경영지원", caps: MONEY }],
  routes: [{ name: "기본", priority: null, steps: [lead, pay(role("관리자"))] }],
  taxKinds: starterTaxKinds,
  categories: ["일반"],
  selfHandling: false,
};

const reviewSteps = [lead, role("재무검토")];
const payer = pay(role("재무담당"));

const c2: Company = {
  teams: [
    ...plainTeams.map((name) => ({ name, lead: `${name}팀장` })),
    { name: "재무", lead: "F" },
    { name: "경영지원실", lead: "P" },
  ],
  people: [
    ...plainTeams.flatMap((team) => [
      ...members(team, [`${team}팀장`], team === "인사" ? ["직원", "관리자"] : ["직원"]),
      ...members(team, [`${team}팀원`]),
    ]),
    { name: "F", team: "재무", roles: ["직원", "관리자", "재무검토"] },
    ...members("재무", ["G", "H"], ["직원", "재무담당"]),
    { name: "P", team: "경영지원실", roles: ["직원", "임원"] },
    { name: "Q", team: "경영지원실", roles: ["직원", "임원", "대체 승인"] },
  ],
  roles: [
    { name: "관리자", caps: [...SETTINGS_CAPS, "expense.manage", "expense.create"] },
    staff,
    {
      name: "재무검토",
      caps: [
        "expense.create",
        "expense.view_all",
        "expense.view_account",
        "expense.backup_approve",
      ],
    },
    {
      name: "재무담당",
      caps: ["expense.create", "expense.view_all", "expense.view_account", "pay"],
    },
    { name: "임원", caps: ["expense.create", "expense.view_all"] },
    { name: "대체 승인", caps: ["expense.backup_approve"] },
  ],
  routes: [
    {
      name: "3천만 이상",
      priority: 1,
      minSupply: 30_000_000,
      steps: [...reviewSteps, person("Q"), person("P"), payer],
    },
    {
      name: "3백만 이상",
      priority: 2,
      minSupply: 3_000_000,
      steps: [...reviewSteps, person("P"), payer],
    },
    { name: "기본", priority: null, steps: [...reviewSteps, payer] },
  ],
  taxKinds: [...starterTaxKinds, { name: "해외 용역(세금 없음)", method: "none" }],
  categories: ["일반", "출장비", "장비"],
  selfHandling: false,
};

const c3: Company = {
  teams: [{ name: "전체", lead: null }],
  people: [
    { name: "K", team: "전체", roles: ["관리자"] },
    { name: "L", team: "전체", roles: ["경리"] },
    ...members(
      "전체",
      Array.from({ length: 10 }, (_, i) => `직원${i + 1}`),
    ),
  ],
  roles: [admin, { name: "경리", caps: MONEY }, staff],
  routes: [{ name: "기본", priority: null, steps: [person("K"), pay(role("경리"))] }],
  taxKinds: starterTaxKinds,
  categories: ["일반"],
  selfHandling: false,
};

const c4: Company = {
  teams: [{ name: "전체", lead: "Z" }],
  people: [{ name: "Z", team: "전체", roles: ["관리자"] }],
  roles: [admin, { name: "경영관리", caps: MONEY }, staff],
  routes: [{ name: "기본", priority: null, steps: [lead, pay(role("경영관리"))] }],
  taxKinds: starterTaxKinds,
  categories: ["일반"],
  selfHandling: false,
};

export const COMPANIES = { c1, c2, c3, c4 };
export type CompanyKey = keyof typeof COMPANIES;

/** 목록에서의 순서(1부터)가 id. 이름이 틀리면 시험이 바로 깨진다. */
const idIn = (list: readonly { name: string }[] | readonly string[], name: string): number => {
  const at = list.findIndex((item) => (typeof item === "string" ? item : item.name) === name);
  if (at < 0) throw new Error(`증명표에 없는 이름: ${name}`);
  return at + 1;
};
const ids = (list: readonly unknown[]) => new Set(list.map((_, i) => i + 1));

/** DB 없이 id 를 순서대로 매긴 결재 순서. */
export function routesOf(key: CompanyKey): RouteDef[] {
  const company = COMPANIES[key];
  return company.routes.map((route, index) => ({
    id: index + 1,
    version: 1,
    name: route.name,
    priority: route.priority,
    archived: false,
    teamIds: [],
    minSupply: route.minSupply === undefined ? null : route.minSupply,
    maxSupply: null,
    taxKindIds: [],
    categoryIds: [],
    steps: route.steps.map((step, i) => ({
      seq: i + 1,
      isPay: step.isPay === true,
      kind: step.kind,
      roleId: step.role === undefined ? null : idIn(company.roles, step.role),
      userId: step.person === undefined ? null : idIn(company.people, step.person),
    })),
  }));
}

export function refsOf(key: CompanyKey): RouteRefs {
  const company = COMPANIES[key];
  const capsOf = (names: string[]) =>
    new Set(names.flatMap((name) => company.roles[idIn(company.roles, name) - 1]!.caps));
  return {
    teams: ids(company.teams),
    roleCaps: new Map(company.roles.map((r, i) => [i + 1, new Set(r.caps)])),
    users: new Map(company.people.map((p, i) => [i + 1, { active: true, caps: capsOf(p.roles) }])),
    taxKinds: ids(company.taxKinds),
    categories: ids(company.categories),
  };
}
