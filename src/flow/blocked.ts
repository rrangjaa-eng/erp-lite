/** 낼 수 없는 사람과 「결재가 막힌 곳」(설정 §6-3·§6-4). 저장하지 않고 매번 표에서 만든다. */
import { and, desc, eq, isNull, ne, or, sql } from "drizzle-orm";
import type { Tx } from "../../db/client";
import {
  adminChangeRequests,
  adminEvents,
  approvalEvents,
  approvalSteps,
  expenseCategories,
  expenses,
  payments,
  roles,
  taxKinds,
  teams,
  users,
} from "../../db/schema";
import { addDays, kstDate, todayKst, type Clock } from "../time";
import { capabilitiesByUser, holdsCap, userIdsWhere } from "./access";
import { withoutCapability, type AdminChange } from "./admin-apply";
import { expireOldRequests } from "./admin-expiry";
import type { Capability } from "./capabilities";
import { receiverQualified } from "./qualify";
import {
  pendingSteps,
  readSelfHandling,
  resolveRoute,
  routeOpenTo,
  type BlockReason,
} from "./resolve";
import { loadRoutes, validateRoutes, type RouteRefs } from "./routes";

export type Blocked = { userId: number; routeId: number; reason: BlockReason; seq: number | null };
export type SelfHandled = { userId: number; routeId: number; approve: boolean; pay: boolean };
export type Submittability = { blocked: Blocked[]; selfHandled: SelfHandled[] };

/** 낼 수 있는 사람 전원 × 그 사람 팀으로 고를 수 있는 순서. */
export async function submittability(tx: Tx): Promise<Submittability> {
  const found: Submittability = { blocked: [], selfHandled: [] };
  const routes = await loadRoutes(tx, "expense");
  const selfHandling = await readSelfHandling(tx);
  const authors = await tx
    .select({ id: users.id, teamId: users.teamId })
    .from(users)
    .where(holdsCap(sql`${users.id}`, "expense.create"))
    .orderBy(users.id);

  for (const author of authors) {
    for (const route of routes.filter((r) => routeOpenTo(r, author.teamId))) {
      const resolved = await resolveRoute(tx, route, author, selfHandling);
      const key = { userId: author.id, routeId: route.id };
      if (!resolved.ok) {
        found.blocked.push({ ...key, reason: resolved.reason, seq: resolved.seq });
      } else if (resolved.self.approve || resolved.self.pay) {
        found.selfHandled.push({ ...key, ...resolved.self });
      }
    }
  }
  return found;
}

export type StuckStep = {
  expenseId: number;
  seq: number;
  actorId: number;
  reason: "INACTIVE" | "NOT_QUALIFIED";
};

async function stuckWithStep(tx: Tx): Promise<(StuckStep & { stepId: number })[]> {
  const pending = await pendingSteps(tx);
  return pending
    .filter((s) => !s.qualified)
    .map(({ stepId, expenseId, seq, actorId, actorActive }) => ({
      stepId,
      expenseId,
      seq,
      actorId,
      reason: actorActive ? ("NOT_QUALIFIED" as const) : ("INACTIVE" as const),
    }));
}

export async function stuckSteps(tx: Tx): Promise<StuckStep[]> {
  return (await stuckWithStep(tx)).map(({ expenseId, seq, actorId, reason }) => ({
    expenseId,
    seq,
    actorId,
    reason,
  }));
}

/** 그 단계를 넘겨받을 수 있는 사람(지금 담당자는 뺀다). 화면이 담당 바꾸기 후보로 쓴다. */
async function withReceivers(tx: Tx) {
  const found: (StuckStep & { receivers: number[] })[] = [];
  for (const { stepId, ...step } of await stuckWithStep(tx)) {
    const receivers = await userIdsWhere(
      tx,
      and(ne(users.id, step.actorId), receiverQualified(stepId, sql`${users.id}`)),
    );
    found.push({ ...step, receivers });
  }
  return found;
}

export async function loadRouteRefs(tx: Tx): Promise<RouteRefs> {
  const teamRows = await tx.select({ id: teams.id }).from(teams);
  const roleRows = await tx.select({ id: roles.id }).from(roles).where(isNull(roles.archivedAt));
  const roleCaps = await tx.execute<{ role_id: number; capability: Capability }>(
    sql`select role_id, capability from role_capabilities`,
  );
  const userRows = await tx.select({ id: users.id, active: users.active }).from(users);
  const held = await capabilitiesByUser(tx);
  const people = new Map(
    userRows.map((u) => [u.id, { active: u.active, caps: held.get(u.id)! }] as const),
  );
  const kinds = await tx.select({ id: taxKinds.id }).from(taxKinds).where(isNull(taxKinds.archivedAt));
  const categories = await tx
    .select({ id: expenseCategories.id })
    .from(expenseCategories)
    .where(eq(expenseCategories.active, true));
  const ids = (rows: { id: number }[]) => new Set(rows.map((r) => r.id));

  return {
    teams: ids(teamRows),
    roleCaps: new Map(
      roleRows.map((r) => [
        r.id,
        new Set(roleCaps.filter((c) => c.role_id === r.id).map((c) => c.capability)),
      ]),
    ),
    users: people,
    taxKinds: ids(kinds),
    categories: ids(categories),
  };
}

/** 그 사람이 빠지면 모두 막히는 일: 대체 승인과 지급을 맡을 사람이 한 명뿐인 경우. */
async function soleHolders(tx: Tx) {
  const found: { cap: "expense.backup_approve" | "pay"; onlyHolder: number; wouldBlock: number[] }[] =
    [];
  for (const cap of ["expense.backup_approve", "pay"] as const) {
    const [onlyHolder, another] = await userIdsWhere(tx, holdsCap(sql`${users.id}`, cap));
    if (onlyHolder === undefined || another !== undefined) continue;
    const without = await withoutCapability(tx, cap, submittability);
    const wouldBlock = [...new Set(without.blocked.map((b) => b.userId))];
    if (wouldBlock.length > 0) found.push({ cap, onlyHolder, wouldBlock });
  }
  return found;
}

const RECENT_DAYS = 30;

/** 최근 30일에 본인이 승인·지급했거나 지급 담당으로 돌려보낸 건. 취소한 승인·지급은 빼고 본다. */
async function recentSelfHandled(tx: Tx, isRecent: (at: Date) => boolean) {
  const decided = await tx
    .select({ expenseId: expenses.id, docNo: expenses.docNo, authorId: expenses.authorId, at: approvalEvents.at })
    .from(approvalEvents)
    .innerJoin(approvalSteps, eq(approvalSteps.id, approvalEvents.stepId))
    .innerJoin(expenses, eq(expenses.id, approvalSteps.expenseId))
    .where(
      and(
        eq(approvalEvents.actorId, expenses.authorId),
        or(
          eq(approvalEvents.kind, "sent_back"),
          // 끝난 승인만: 정의는 approval_step_completed 하나다.
          and(
            eq(approvalEvents.kind, "approved"),
            sql`approval_step_completed(${approvalSteps.id})`,
            eq(approvalSteps.approvedBy, expenses.authorId),
          ),
        ),
      ),
    );
  const paid = await tx
    .select({ expenseId: expenses.id, docNo: expenses.docNo, authorId: expenses.authorId, at: payments.paidAt })
    .from(payments)
    .innerJoin(expenses, eq(expenses.id, payments.expenseId))
    .where(and(eq(payments.paidBy, expenses.authorId), isNull(payments.cancelledAt)));

  const latest = new Map<number, (typeof paid)[number]>();
  for (const row of [...decided, ...paid].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    if (isRecent(row.at)) latest.set(row.expenseId, row);
  }
  return [...latest.values()].map((row) => ({ ...row, at: row.at.toISOString() }));
}

export async function blockedList(tx: Tx, now: Clock) {
  await expireOldRequests(tx, now);
  const since = addDays(todayKst(now), -RECENT_DAYS);
  const isRecent = (at: Date) => kstDate(at) >= since;

  const can = await submittability(tx);
  const routes = await loadRoutes(tx, "expense");
  const shadowed = validateRoutes(routes, await loadRouteRefs(tx))
    .filter((i) => i.code === "SHADOWED")
    .map((i) => ({ routeId: i.routeId! }));
  const requests = await tx
    .select()
    .from(adminChangeRequests)
    .where(eq(adminChangeRequests.status, "pending"))
    .orderBy(adminChangeRequests.id);
  const [switched] = await tx
    .select()
    .from(adminEvents)
    .where(and(eq(adminEvents.kind, "company"), eq(adminEvents.target, "company:self_handling")))
    .orderBy(desc(adminEvents.id))
    .limit(1);
  const alone = await tx
    .select()
    .from(adminEvents)
    .where(eq(adminEvents.alone, true))
    .orderBy(adminEvents.id);

  return {
    a: can.blocked,
    b: await withReceivers(tx),
    c: await soleHolders(tx),
    d: shadowed,
    e: requests.map((r) => ({
      requestId: r.id,
      requestedBy: r.requestedBy,
      createdAt: r.createdAt.toISOString(),
      change: r.change as AdminChange,
      reason: r.reason,
    })),
    f: {
      switch: {
        enabled: await readSelfHandling(tx),
        by: switched ? switched.actorId : null,
        at: switched ? switched.at.toISOString() : null,
      },
      selfRoutes: can.selfHandled,
      recentSelf: await recentSelfHandled(tx, isRecent),
      alone: alone
        .filter((e) => isRecent(e.at))
        // alone 은 사람이 바꾼 기록에만 선다.
        .map((e) => ({ eventId: e.id, at: e.at.toISOString(), kind: e.kind, actorId: e.actorId! })),
    },
  };
}

export type BlockedList = Awaited<ReturnType<typeof blockedList>>;
