/** 지급 화면이 읽는 것: 내가 지급할 것(은행 순)과, 내가 취소할 수 있는 지급. */
import { desc, eq, isNull, and, sql } from "drizzle-orm";
import type { Tx } from "../../db/client";
import { expenseRounds, expenses, payments } from "../../db/schema";
import { LIST_ROW_LIMIT } from "../limits";
import { todayKst, type Clock } from "../time";
import { loadActor } from "./access";
import { storedAmounts } from "./amounts";
import { AppError } from "./errors";
import { cancellableBy, type Actor } from "./permissions";
import { maskAccount, payQueue } from "./queries";
import { currentRound } from "./rounds";

type Source = {
  id: number;
  version: number;
  docNo: string | null;
  title: string;
  payeeName: string;
  payeeBank: string;
  payeeAccountNo: string;
  supplyKrw: number;
};

/** 화면에 나가는 칸. 계좌는 이미 가린 것만 받는다. */
const shown = (e: Source, amounts: ReturnType<typeof storedAmounts>) => ({
  id: e.id,
  version: e.version,
  docNo: e.docNo,
  title: e.title,
  payeeName: e.payeeName,
  bank: e.payeeBank,
  account: e.payeeAccountNo,
  supplyKrw: e.supplyKrw,
  ...amounts,
});

export async function payScreen(tx: Tx, who: Actor, clock: Clock) {
  const actor = await loadActor(tx, who.id);
  if (!actor.caps.has("pay")) throw new AppError("FORBIDDEN");

  const waiting = await payQueue(tx, actor);
  const queue = waiting.items.map((e) => shown(e, e.amounts));
  // 살아 있는 지급은 지금 회차의 것이다. 최근에 지급한 것부터.
  const done = await tx
    .select({
      expense: expenses,
      round: expenseRounds,
      payment: payments,
      // 화면의 건수는 상한으로 자르기 전 모든 줄의 것(창 함수는 LIMIT 앞에서 센다).
      all: sql<number>`(count(*) over ())::int`,
    })
    .from(payments)
    .innerJoin(expenses, eq(expenses.id, payments.expenseId))
    .innerJoin(expenseRounds, currentRound)
    .where(and(isNull(payments.cancelledAt), cancellableBy(actor)))
    .orderBy(desc(payments.id))
    .limit(LIST_ROW_LIMIT);
  const paid = done.map(({ expense, round, payment }) => ({
    ...shown(maskAccount({ ...expense, ...round }), storedAmounts(payment)),
    payDate: payment.payDate,
  }));

  return { today: todayKst(clock), queue, paid, counts: { queue: waiting.count, paid: done.length === 0 ? 0 : done[0]!.all } };
}

export type PayScreen = Awaited<ReturnType<typeof payScreen>>;
export type PayRow = PayScreen["queue"][number];
export type PaidRow = PayScreen["paid"][number];
