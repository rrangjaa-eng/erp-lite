import { and, asc, eq, inArray, isNull } from "drizzle-orm";
import type { Tx } from "../../db/client";
import {
  approvalRoutes,
  routeCategories,
  routeSteps,
  routeTaxKinds,
  routeTeams,
  type DOCUMENT_TYPES,
} from "../../db/schema";
import { MAX_WON } from "../limits";
import type { Capability } from "./capabilities";
import { AppError } from "./errors";
import type { RouteDef, RouteIssue, RouteQuery, StepDef } from "./route-types";

/** 빈 조건 목록은 「무엇이든」. */
const allows = (ids: readonly number[], id: number) => ids.length === 0 || ids.includes(id);

function matches(route: RouteDef, q: RouteQuery): boolean {
  return (
    allows(route.teamIds, q.teamId) &&
    (route.minSupply === null || q.supply >= route.minSupply) &&
    (route.maxSupply === null || q.supply < route.maxSupply) &&
    allows(route.taxKindIds, q.taxKindId) &&
    allows(route.categoryIds, q.categoryId)
  );
}

type Conditional = RouteDef & { priority: number };

const conditionals = (routes: readonly RouteDef[]): Conditional[] =>
  routes
    .filter((r): r is Conditional => !r.archived && r.priority !== null)
    .sort((a, b) => a.priority - b.priority);

const defaults = (routes: readonly RouteDef[]) =>
  routes.filter((r) => !r.archived && r.priority === null);

/** 조건 순서를 우선순위 작은 것부터 보고 처음 맞는 것, 없으면 기본(설정 §5-2). */
export function chooseRoute(routes: readonly RouteDef[], q: RouteQuery): RouteDef {
  const found = conditionals(routes).find((r) => matches(r, q)) ?? defaults(routes)[0];
  if (!found) throw new AppError("SETTING_INVALID", "approval_routes");
  return found;
}

/** 결재 순서가 가리키는, 지금 살아 있는 것들. */
export type RouteRefs = {
  teams: ReadonlySet<number>;
  roleCaps: ReadonlyMap<number, ReadonlySet<Capability>>;
  users: ReadonlyMap<number, { active: boolean; caps: ReadonlySet<Capability> }>;
  taxKinds: ReadonlySet<number>;
  categories: ReadonlySet<number>;
};

/** a 의 조건 목록이 b 의 조건 목록을 모두 품는가. */
const contains = (a: readonly number[], b: readonly number[]) =>
  a.length === 0 || (b.length > 0 && b.every((id) => a.includes(id)));

/** b 에 맞는 건이 모두 a 에도 맞는가. */
function covers(a: RouteDef, b: RouteDef): boolean {
  const low = a.minSupply === null || a.minSupply === 0;
  return (
    contains(a.teamIds, b.teamIds) &&
    contains(a.taxKindIds, b.taxKindIds) &&
    contains(a.categoryIds, b.categoryIds) &&
    (low || (b.minSupply !== null && b.minSupply >= a.minSupply!)) &&
    (a.maxSupply === null || (b.maxSupply !== null && b.maxSupply <= a.maxSupply))
  );
}

/** 「2가」·「3이」: 숫자를 읽은 끝소리에 맞는 조사. */
const subject = (n: number) => `${n}${[2, 4, 5, 9].includes(Math.abs(n % 10)) ? "가" : "이"}`;

function supplyRangeOk({ minSupply, maxSupply }: RouteDef): boolean {
  const low = minSupply === null ? 0 : minSupply;
  const high = maxSupply === null ? MAX_WON : maxSupply;
  return (
    Number.isSafeInteger(low) &&
    Number.isSafeInteger(high) &&
    low >= 0 &&
    low < high &&
    high <= MAX_WON
  );
}

function stepAlive(step: StepDef, refs: RouteRefs): boolean {
  if (step.kind === "role") return step.roleId !== null && refs.roleCaps.has(step.roleId);
  if (step.kind === "person") {
    return step.userId !== null && refs.users.get(step.userId)?.active === true;
  }
  return true;
}

/** 지급 단계에 지정한 역할·사람이 '지급' 능력을 갖는가. 팀장은 풀 때 확인한다. */
function payCapMissing(step: StepDef, refs: RouteRefs): string | null {
  if (step.kind === "role" && !refs.roleCaps.get(step.roleId!)?.has("pay")) {
    return "이 역할에는 '지급' 능력이 없어요.";
  }
  if (step.kind === "person" && !refs.users.get(step.userId!)?.caps.has("pay")) {
    return "이 사람에게는 '지급' 능력이 없어요.";
  }
  return null;
}

function routeIssues(route: RouteDef, refs: RouteRefs): RouteIssue[] {
  const issues: RouteIssue[] = [];
  const add = (code: RouteIssue["code"], message: string) =>
    issues.push({ routeId: route.id, code, message });

  const conditions = [route.teamIds, route.taxKindIds, route.categoryIds];
  const bare =
    route.minSupply === null && route.maxSupply === null && conditions.every((c) => c.length === 0);
  if (route.priority === null && !bare) {
    add("NO_DEFAULT", "기본 결재 순서에는 조건을 둘 수 없어요.");
  }
  if (!supplyRangeOk(route)) add("SUPPLY_RANGE", "'이상'이 '미만'보다 작아야 해요.");
  if (route.steps.every((s) => s.isPay)) {
    add("NO_APPROVAL_STEP", "승인 단계가 하나 이상 있어야 해요.");
  }

  const pays = route.steps.filter((s) => s.isPay);
  const last = Math.max(...route.steps.map((s) => s.seq));
  if (pays.length !== 1 || pays[0]!.seq !== last) {
    add("PAY_STEP", "지급 단계는 하나, 맨 끝에 있어야 해요.");
  }

  const dead =
    !route.teamIds.every((id) => refs.teams.has(id)) ||
    !route.taxKindIds.every((id) => refs.taxKinds.has(id)) ||
    !route.categoryIds.every((id) => refs.categories.has(id)) ||
    !route.steps.every((s) => stepAlive(s, refs));
  if (dead) add("REF_DEAD", "지워졌거나 쓸 수 없는 대상이 있어요.");

  for (const step of pays.filter((s) => stepAlive(s, refs))) {
    const message = payCapMissing(step, refs);
    if (message) add("PAY_CAP_MISSING", message);
  }
  return issues;
}

/** 저장·막힌 곳·시험이 같이 쓰는 검증(설정 §5-7). SHADOWED 만 경고다. */
export function validateRoutes(routes: readonly RouteDef[], refs: RouteRefs): RouteIssue[] {
  const issues: RouteIssue[] = [];
  const whole = (code: RouteIssue["code"], message: string) =>
    issues.push({ routeId: null, code, message });

  if (defaults(routes).length !== 1) whole("NO_DEFAULT", "기본 결재 순서가 하나 있어야 해요.");

  const ordered = conditionals(routes);
  const priorities = ordered.map((r) => r.priority);
  for (const p of new Set(priorities.filter((p, i) => priorities.indexOf(p) !== i))) {
    whole("PRIORITY_DUP", `우선순위 ${subject(p)} 겹쳐요.`);
  }

  for (const route of routes.filter((r) => !r.archived)) issues.push(...routeIssues(route, refs));

  for (const route of ordered) {
    if (ordered.some((first) => first.priority < route.priority && covers(first, route))) {
      issues.push({
        routeId: route.id,
        code: "SHADOWED",
        message: "이 순서에 가려 한 번도 안 고르는 순서예요.",
      });
    }
  }
  return issues;
}

type ConditionTable = typeof routeTeams;

/** 보관 안 된 결재 순서 전부. 조건 순서가 우선순위대로, 기본이 마지막. */
export async function loadRoutes(
  tx: Tx,
  docType: (typeof DOCUMENT_TYPES)[number],
): Promise<RouteDef[]> {
  const rows = await tx
    .select()
    .from(approvalRoutes)
    .where(and(eq(approvalRoutes.documentType, docType), isNull(approvalRoutes.archivedAt)))
    .orderBy(asc(approvalRoutes.priority));
  const ids = rows.map((r) => r.id);

  const conditionIds = async (table: ConditionTable) => {
    const found = await tx
      .select()
      .from(table)
      .where(inArray(table.routeId, ids))
      .orderBy(asc(table.targetId));
    return (routeId: number) => found.filter((c) => c.routeId === routeId).map((c) => c.targetId);
  };
  const teamIds = await conditionIds(routeTeams);
  const taxKindIds = await conditionIds(routeTaxKinds);
  const categoryIds = await conditionIds(routeCategories);
  const steps = await tx
    .select()
    .from(routeSteps)
    .where(inArray(routeSteps.routeId, ids))
    .orderBy(asc(routeSteps.seq));

  return rows.map((r) => ({
    id: r.id,
    version: r.version,
    name: r.name,
    priority: r.priority,
    archived: false,
    teamIds: teamIds(r.id),
    minSupply: r.minSupplyKrw,
    maxSupply: r.maxSupplyKrw,
    taxKindIds: taxKindIds(r.id),
    categoryIds: categoryIds(r.id),
    steps: steps
      .filter((s) => s.routeId === r.id)
      .map((s) => ({
        seq: s.seq,
        isPay: s.isPay,
        kind: s.assigneeKind,
        roleId: s.roleId,
        userId: s.userId,
      })),
  }));
}
