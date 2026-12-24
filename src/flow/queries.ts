import { asc, desc, eq, type SQL } from "drizzle-orm";
import type { Tx } from "../../db/client";
import { evidenceFiles, expenses, payments } from "../../db/schema";
import { LIST_ROW_LIMIT } from "../limits";
import { sumWon } from "../money/types";
import { todayKst, type Clock } from "../time";
import { amountsOf } from "./amounts";
import { ACTIONS, TRANSITIONS } from "./machine";
import { AppError } from "./errors";
import { can, inboxFor, payQueueFor, visibleTo, type Actor } from "./permissions";
import { settingOn } from "./rates";
import { loadExpense } from "./transition";

const selfAllowed = (tx: Tx, clock: Clock) =>
  settingOn(tx, "allow_self_approval", todayKst(clock));

/** 계좌 번호를 가리는 유일한 자리. 모든 조회 결과는 이것을 거쳐 나간다. */
export function maskAccount<T extends { payeeAccountNo: string }>(row: T): T {
  return { ...row, payeeAccountNo: `***${row.payeeAccountNo.slice(-4)}` };
}

/** 지출결의 목록의 공통 읽기: 거름·순서만 다르고, 행 수 상한과 계좌 가림은 늘 같다. */
async function readList(tx: Tx, where: SQL | undefined, ...order: SQL[]) {
  const rows = await tx
    .select()
    .from(expenses)
    .where(where)
    .orderBy(...order)
    .limit(LIST_ROW_LIMIT);
  return rows.map(maskAccount);
}

export function listExpenses(tx: Tx, actor: Actor) {
  return readList(tx, visibleTo(actor), desc(expenses.id));
}

export async function listInbox(tx: Tx, actor: Actor, clock: Clock) {
  const allowSelf = await selfAllowed(tx, clock);
  return readList(tx, inboxFor(actor, allowSelf), asc(expenses.id));
}

/** 지급 대상(은행 순)과 합계. 합계는 건별 저장값을 더할 뿐 세금을 다시 셈하지 않는다. */
export async function payQueue(tx: Tx, actor: Actor, clock: Clock) {
  const allowSelf = await selfAllowed(tx, clock);
  const where = payQueueFor(actor, allowSelf);
  const rows = await readList(tx, where, asc(expenses.payeeBank), asc(expenses.id));
  // 승인 상태에는 살아 있는 지급이 없고, 제출을 거쳤으므로 미리보기 금액이 있다.
  const items = rows.map((e) => ({ ...e, amounts: amountsOf({ ...e, payments: [] })! }));
  const total = (key: "vat" | "withholding" | "companyBorne" | "payable") =>
    sumWon(items.map((item) => item.amounts[key]));
  const summary = {
    supply: sumWon(items.map((item) => item.supplyKrw)),
    vat: total("vat"),
    withholding: total("withholding"),
    companyBorne: total("companyBorne"),
    payable: total("payable"),
  };
  return { items, summary };
}

/** 계좌 번호 전체는 이 조회로만 나간다. */
export async function revealAccount(tx: Tx, actor: Actor, expenseId: number, clock: Clock) {
  const { expense, facts } = await loadExpense(tx, actor, expenseId);
  const allowSelf = await selfAllowed(tx, clock);
  const denied = can(actor, "view_account", facts, { allowSelf });
  if (denied) throw new AppError(denied);
  return {
    bank: expense.payeeBank,
    accountNo: expense.payeeAccountNo,
    holder: expense.payeeAccountHolder,
  };
}

/** 상세: 결재 이력·지급 이력·증빙·금액과, 이 사람이 지금 할 수 있는 행동. */
export async function getExpense(tx: Tx, actor: Actor, expenseId: number, clock: Clock) {
  const { expense, steps, events, facts } = await loadExpense(tx, actor, expenseId);
  const paid = await tx
    .select()
    .from(payments)
    .where(eq(payments.expenseId, expenseId))
    .orderBy(asc(payments.id));
  // 저장 키와 해시는 화면에 내보내지 않는다.
  const { id, fileName, mime, sizeBytes, uploadedBy, uploadedAt } = evidenceFiles;
  const evidence = await tx
    .select({ id, fileName, mime, sizeBytes, uploadedBy, uploadedAt })
    .from(evidenceFiles)
    .where(eq(evidenceFiles.expenseId, expenseId))
    .orderBy(asc(evidenceFiles.id));
  const allowSelf = await selfAllowed(tx, clock);
  const allowed = (a: Parameters<typeof can>[1]) => !can(actor, a, facts, { allowSelf });
  const actions = [
    ...ACTIONS.filter((a) => TRANSITIONS[expense.status][a] && allowed(a)),
    ...(["view_account"] as const).filter(allowed),
  ];
  return {
    ...maskAccount(expense),
    steps,
    events,
    payments: paid.map(maskAccount),
    evidence,
    amounts: amountsOf({ ...expense, payments: paid }),
    actions,
  };
}
