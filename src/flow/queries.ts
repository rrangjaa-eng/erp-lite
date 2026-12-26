import { and, asc, count, desc, eq, inArray, sql, type AnyColumn, type SQL } from "drizzle-orm";
import type { Tx } from "../../db/client";
import {
  evidenceFiles,
  expenseRoundFiles,
  expenseRounds,
  expenses,
  payments,
} from "../../db/schema";
import { LIST_ROW_LIMIT } from "../limits";
import { loadActor } from "./access";
import { amountsOf, storedAmounts } from "./amounts";
import { ACTIONS, TRANSITIONS } from "./machine";
import { AppError } from "./errors";
import {
  can,
  factsForRound,
  fileAccess,
  inboxFor,
  payQueueFor,
  seesCurrent,
  visibleRounds,
  visibleTo,
  type Actor,
} from "./permissions";
import { currentRound } from "./rounds";
import { contentOf } from "./submit";
import { loadExpense } from "./transition";

/** 계좌 번호를 가리는 유일한 자리. 모든 조회 결과는 이것을 거쳐 나간다. */
export function maskAccount<T extends { payeeAccountNo: string }>(row: T): T {
  return { ...row, payeeAccountNo: `***${row.payeeAccountNo.slice(-4)}` };
}

type Expense = typeof expenses.$inferSelect;
type Round = typeof expenseRounds.$inferSelect;

/** 지금 내용을 못 보는 사람에게는 볼 수 있는 마지막 회차의 제출본을 보여 준다. */
const shownAs = (actor: Actor, expense: Expense, latest: Round | undefined): Expense =>
  seesCurrent(actor, expense.authorId) ? expense : { ...expense, ...contentOf(latest!) };

/**
 * 화면의 합계는 행 수 상한으로 자른 목록이 아니라 SQL 로 모든 줄에서 셈한다. 상한 없는 십진 문자열(지출 §6).
 */
export const sumText = (column: AnyColumn) => sql<string>`coalesce(sum(${column}), 0)::text`;

/**
 * 지출결의 내용(제목·금액·받는 분)을 그 사람에게 보여 줄 모습으로 읽는 한 자리(지출 §4-4).
 * 안 보이는 건은 빠지고, 지난 회차 참여자는 볼 수 있는 회차의 내용만 받는다.
 */
export async function readShown(
  tx: Tx,
  actor: Actor,
  where?: SQL,
  limit = LIST_ROW_LIMIT,
  order = desc(expenses.id),
) {
  const rows = await tx
    .select()
    .from(expenses)
    .where(and(visibleTo(actor), where))
    .orderBy(order)
    .limit(limit);
  const hidden = rows.filter((e) => !seesCurrent(actor, e.authorId)).map((e) => e.id);
  const rounds = await tx
    .select()
    .from(expenseRounds)
    .where(and(inArray(expenseRounds.expenseId, hidden), visibleRounds(actor)))
    .orderBy(asc(expenseRounds.round));
  // 뒤의 회차가 앞의 것을 덮어, 건마다 볼 수 있는 마지막 회차가 남는다.
  const latest = new Map(rounds.map((r) => [r.expenseId, r]));
  return rows.map((e) => shownAs(actor, e, latest.get(e.id)));
}

export async function listExpenses(tx: Tx, who: Actor) {
  const actor = await loadActor(tx, who.id);
  return (await readShown(tx, actor)).map(maskAccount);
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
  const [totals] = await tx
    .select({
      count: count(),
      supply: sumText(expenseRounds.supplyKrw),
      vat: sumText(expenseRounds.vat),
      withholding: sumText(expenseRounds.withholding),
      companyBorne: sumText(expenseRounds.companyBorne),
      payable: sumText(expenseRounds.payable),
    })
    .from(expenses)
    .innerJoin(expenseRounds, currentRound)
    .where(where);
  const { count: all, ...summary } = totals!;
  return { items, count: all, summary };
}

type Loaded = Awaited<ReturnType<typeof loadExpense>>;

/**
 * 계좌를 볼 때의 원본. 회차를 안 주면 고칠 수 있는 작성자는 지금 내용, 그 밖에는 지금 회차.
 * 볼 수 없는 회차면 undefined. 지급 담당이라서 보는 것은 지금 회차뿐이다(설정 §3-5).
 */
function accountView({ actor, expense, round, rounds, facts, view }: Loaded, asked?: number) {
  const editing =
    asked === undefined && actor.id === expense.authorId && TRANSITIONS[expense.status].edit;
  if (editing) return { source: expense, facts };
  const number = asked ?? round?.round;
  if (number === undefined) return { source: undefined, facts };
  const source = view.rounds.includes(number) ? rounds.find((r) => r.round === number) : undefined;
  return { source, facts: factsForRound(facts, number), hidden: !source };
}

/** 계좌 번호 전체는 이 조회로만 나간다. */
export async function revealAccount(tx: Tx, who: Actor, expenseId: number, asked?: number) {
  const loaded = await loadExpense(tx, who, expenseId);
  const { source, facts, hidden } = accountView(loaded, asked);
  if (hidden) throw new AppError("NOT_FOUND");
  const denied = can(loaded.actor, "view_account", facts);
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
  const { actor, expense, facts, view } = loaded;
  const visible = <T extends { round: number }>(rows: readonly T[]) =>
    rows.filter((r) => view.rounds.includes(r.round));
  const rounds = visible(loaded.rounds);
  const steps = visible(loaded.steps);
  const stepIds = new Set(steps.map((s) => s.id));
  const events = loaded.events.filter((e) => stepIds.has(e.stepId));
  const paid = visible(
    await tx
      .select()
      .from(payments)
      .where(eq(payments.expenseId, expenseId))
      .orderBy(asc(payments.id)),
  );
  // 저장 키와 해시는 화면에 내보내지 않는다.
  const { id, fileName, mime, sizeBytes, uploadedBy, uploadedAt, inNextRound, isAccountDoc } =
    evidenceFiles;
  const files = await tx
    .select({ id, fileName, mime, sizeBytes, uploadedBy, uploadedAt, inNextRound, isAccountDoc })
    .from(evidenceFiles)
    .where(eq(evidenceFiles.expenseId, expenseId))
    .orderBy(asc(evidenceFiles.id));
  const roundFiles = visible(
    await tx
      .select()
      .from(expenseRoundFiles)
      .where(eq(expenseRoundFiles.expenseId, expenseId))
      .orderBy(asc(expenseRoundFiles.round), asc(expenseRoundFiles.fileId)),
  );
  const evidence = files.flatMap((file) => {
    const sent = roundFiles.filter((f) => f.fileId === file.id).map((f) => f.round);
    const { visible: seen, readable } = fileAccess(actor, facts, view, file, sent);
    if (!seen) return [];
    // 다음에 넣을지는 아직 안 낸 수정이고, 계좌 증빙의 이름은 계좌를 볼 수 있는 사람만 본다.
    return {
      ...file,
      fileName: readable ? file.fileName : null,
      inNextRound: view.current ? file.inNextRound : null,
    };
  });
  const allowed = (a: Parameters<typeof can>[1]) => !can(actor, a, facts);
  const account = accountView(loaded);
  const actions = [
    ...ACTIONS.filter((a) => TRANSITIONS[expense.status][a] && allowed(a)),
    ...(["view_account"] as const).filter((a) => account.source && allowed(a)),
  ];
  const current = rounds.find((r) => r.round === expense.round);
  return {
    ...maskAccount(shownAs(actor, expense, rounds.at(-1))),
    rounds: rounds.map(maskAccount),
    steps,
    events,
    payments: paid,
    evidence,
    roundFiles,
    amounts: amountsOf(expense.status, current, paid),
    actions,
  };
}
