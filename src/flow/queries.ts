import { asc, desc, eq, type SQL } from "drizzle-orm";
import type { Tx } from "../../db/client";
import {
  evidenceFiles,
  expenseRoundFiles,
  expenseRounds,
  expenses,
  payments,
} from "../../db/schema";
import { LIST_ROW_LIMIT } from "../limits";
import { sumWon } from "../money/types";
import { loadActor } from "./access";
import { amountsOf, storedAmounts } from "./amounts";
import { ACTIONS, TRANSITIONS } from "./machine";
import { AppError } from "./errors";
import { can, inboxFor, payQueueFor, visibleTo, type Actor } from "./permissions";
import { currentRound } from "./rounds";
import { loadExpense } from "./transition";

/** 계좌 번호를 가리는 유일한 자리. 모든 조회 결과는 이것을 거쳐 나간다. */
export function maskAccount<T extends { payeeAccountNo: string }>(row: T): T {
  return { ...row, payeeAccountNo: `***${row.payeeAccountNo.slice(-4)}` };
}

export async function listExpenses(tx: Tx, who: Actor) {
  const actor = await loadActor(tx, who.id);
  const rows = await tx
    .select()
    .from(expenses)
    .where(visibleTo(actor))
    .orderBy(desc(expenses.id))
    .limit(LIST_ROW_LIMIT);
  return rows.map(maskAccount);
}

/** 결재함·지급 대상의 공통 읽기: 내용과 금액은 이번 회차의 것. 행 수 상한과 계좌 가림은 늘 같다. */
async function readSubmitted(tx: Tx, where: SQL, ...order: SQL[]) {
  const rows = await tx
    .select({ expense: expenses, round: expenseRounds })
    .from(expenses)
    .innerJoin(expenseRounds, currentRound)
    .where(where)
    .orderBy(...order)
    .limit(LIST_ROW_LIMIT);
  return rows.map(({ expense, round }) =>
    maskAccount({ ...expense, ...round, amounts: storedAmounts(round) }),
  );
}

export async function listInbox(tx: Tx, who: Actor) {
  const actor = await loadActor(tx, who.id);
  return readSubmitted(tx, inboxFor(actor), asc(expenses.id));
}

/** 지급 대상(은행 순)과 합계. 합계는 건별 저장값을 더할 뿐 세금을 다시 셈하지 않는다. */
export async function payQueue(tx: Tx, who: Actor) {
  const actor = await loadActor(tx, who.id);
  const where = payQueueFor(actor);
  const items = await readSubmitted(tx, where, asc(expenseRounds.payeeBank), asc(expenses.id));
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

type Loaded = Awaited<ReturnType<typeof loadExpense>>;

/** 계좌를 볼 때의 원본: 고칠 수 있는 작성자는 지금 내용, 그 밖에는 낸 회차. */
const accountSource = ({ actor, expense, round }: Loaded) =>
  actor.id === expense.authorId && TRANSITIONS[expense.status].edit ? expense : round;

/** 계좌 번호 전체는 이 조회로만 나간다. */
export async function revealAccount(tx: Tx, who: Actor, expenseId: number) {
  const loaded = await loadExpense(tx, who, expenseId);
  const source = accountSource(loaded);
  const denied = can(loaded.actor, "view_account", loaded.facts);
  if (denied || !source) throw new AppError(denied ?? "FORBIDDEN");
  return {
    bank: source.payeeBank,
    accountNo: source.payeeAccountNo,
    holder: source.payeeAccountHolder,
  };
}

/** 상세: 회차·결재 이력·지급 이력·증빙·금액과, 이 사람이 지금 할 수 있는 행동. */
export async function getExpense(tx: Tx, who: Actor, expenseId: number) {
  const loaded = await loadExpense(tx, who, expenseId);
  const { actor, expense, round, rounds, steps, events, facts } = loaded;
  const paid = await tx
    .select()
    .from(payments)
    .where(eq(payments.expenseId, expenseId))
    .orderBy(asc(payments.id));
  // 저장 키와 해시는 화면에 내보내지 않는다.
  const { id, fileName, mime, sizeBytes, uploadedBy, uploadedAt, inNextRound } = evidenceFiles;
  const evidence = await tx
    .select({ id, fileName, mime, sizeBytes, uploadedBy, uploadedAt, inNextRound })
    .from(evidenceFiles)
    .where(eq(evidenceFiles.expenseId, expenseId))
    .orderBy(asc(evidenceFiles.id));
  const roundFiles = await tx
    .select()
    .from(expenseRoundFiles)
    .where(eq(expenseRoundFiles.expenseId, expenseId))
    .orderBy(asc(expenseRoundFiles.round), asc(expenseRoundFiles.fileId));
  const allowed = (a: Parameters<typeof can>[1]) => !can(actor, a, facts);
  const actions = [
    ...ACTIONS.filter((a) => TRANSITIONS[expense.status][a] && allowed(a)),
    ...(["view_account"] as const).filter((a) => accountSource(loaded) && allowed(a)),
  ];
  return {
    ...maskAccount(expense),
    rounds: rounds.map(maskAccount),
    steps,
    events,
    payments: paid,
    evidence,
    roundFiles,
    amounts: amountsOf(expense.status, round, paid),
    actions,
  };
}
