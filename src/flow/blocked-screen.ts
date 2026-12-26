/** 「결재가 막힌 곳」 화면이 읽는 것. 목록은 blockedList, 여기서는 이름과 고칠 수단을 붙인다. */
import { asc, inArray, sql } from "drizzle-orm";
import type { Tx } from "../../db/client";
import { expenses, roles } from "../../db/schema";
import type { Clock } from "../time";
import type { Actor } from "./access";
import { companySetting } from "./admin-apply";
import { adminNav, everyone, teamNames } from "./admin-queries";
import { blockedList } from "./blocked";
import { canViewAdmin } from "./capabilities";
import { AppError } from "./errors";
import { readShown } from "./queries";
import { loadRoutes } from "./routes";

/**
 * 막힌 단계가 있는 지출결의. 제목은 그 사람이 볼 수 있는 내용의 것만 준다(readShown).
 * 담당 바꾸기는 지금 차례이고 manages_expense 일 때만(행동 때 transition 이 다시 본다).
 */
async function stuckExpenses(tx: Tx, actor: Actor, ids: number[]) {
  const rows = await tx
    .select({
      id: expenses.id,
      docNo: expenses.docNo,
      authorId: expenses.authorId,
      currentSeq: expenses.currentSeq,
      version: expenses.version,
      manages: sql<boolean>`manages_expense(${actor.id}::int, ${expenses.id})`,
    })
    .from(expenses)
    .where(inArray(expenses.id, ids));
  const seen = await readShown(tx, actor, inArray(expenses.id, ids), ids.length);
  const titles = new Map(seen.map((e) => [e.id, e.title]));
  return new Map(rows.map((row) => [row.id, { ...row, title: titles.get(row.id) ?? null }]));
}

export async function blockedScreen(tx: Tx, actor: Actor, now: Clock) {
  if (!canViewAdmin(actor.caps)) throw new AppError("FORBIDDEN");
  const list = await blockedList(tx, now);
  const found = await stuckExpenses(tx, actor, [...new Set(list.b.map((s) => s.expenseId))]);
  const switched = await companySetting(tx, "self_handling");

  return {
    me: actor.id,
    /** 고칠 화면 가운데 열 수 있는 것. */
    open: adminNav(actor),
    people: (await everyone(tx)).map(({ id, name, teamId }) => ({ id, name, teamId })),
    teams: await teamNames(tx),
    roles: await tx.select({ id: roles.id, name: roles.name }).from(roles).orderBy(asc(roles.id)),
    routes: (await loadRoutes(tx, "expense")).map(({ id, name }) => ({ id, name })),
    a: list.a,
    b: list.b.flatMap((step) => {
      const expense = found.get(step.expenseId);
      if (!expense) return [];
      const { docNo, title, authorId, currentSeq, version, manages } = expense;
      const current = currentSeq === step.seq;
      const canReassign = manages && current;
      return [{ ...step, docNo, title, authorId, version, current, canReassign }];
    }),
    c: list.c,
    d: list.d,
    e: list.e,
    f: {
      ...list.f,
      // 한 번도 안 바꾼 설정의 version 은 0.
      switch: { ...list.f.switch, version: switched ? switched.version : 0 },
    },
    /** 회사 규칙 바꾸기와 요청 승인·거절. */
    can: { rules: actor.caps.has("settings.roles") },
  };
}

export type BlockedScreen = Awaited<ReturnType<typeof blockedScreen>>;
