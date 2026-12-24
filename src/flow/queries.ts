import { asc, desc, eq } from "drizzle-orm";
import type { Tx } from "../../db/client";
import { expenses, payments } from "../../db/schema";
import { LIST_ROW_LIMIT } from "../limits";
import { todayKst, type Clock } from "../time";
import { amountsOf } from "./amounts";
import { ACTIONS, TRANSITIONS } from "./machine";
import { can, inboxFor, visibleTo, type Actor } from "./permissions";
import { settingOn } from "./rates";
import { loadExpense } from "./transition";

export function listExpenses(tx: Tx, actor: Actor) {
  return tx
    .select()
    .from(expenses)
    .where(visibleTo(actor))
    .orderBy(desc(expenses.id))
    .limit(LIST_ROW_LIMIT);
}

export async function listInbox(tx: Tx, actor: Actor, clock: Clock) {
  const allowSelf = await settingOn(tx, "allow_self_approval", todayKst(clock));
  return tx
    .select()
    .from(expenses)
    .where(inboxFor(actor, allowSelf))
    .orderBy(asc(expenses.id))
    .limit(LIST_ROW_LIMIT);
}

/** 상세: 결재 이력·지급 이력·금액과, 이 사람이 지금 할 수 있는 행동. */
export async function getExpense(tx: Tx, actor: Actor, expenseId: number, clock: Clock) {
  const { expense, steps, events, facts } = await loadExpense(tx, actor, expenseId);
  const paid = await tx
    .select()
    .from(payments)
    .where(eq(payments.expenseId, expenseId))
    .orderBy(asc(payments.id));
  const allowSelf = await settingOn(tx, "allow_self_approval", todayKst(clock));
  const actions = ACTIONS.filter(
    (a) => TRANSITIONS[expense.status][a] && !can(actor, a, facts, { allowSelf }),
  );
  const amounts = amountsOf({ ...expense, payments: paid });
  return { ...expense, steps, events, payments: paid, amounts, actions };
}
