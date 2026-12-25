import { and, eq } from "drizzle-orm";
import { approvalSteps, expenseRounds, expenses } from "../../db/schema";

/** 지출결의의 지금 회차를 잇는 조건. */
export const currentRound = and(
  eq(expenseRounds.expenseId, expenses.id),
  eq(expenseRounds.round, expenses.round),
);

/** 결재 단계가 속한 회차를 잇는 조건. */
export const stepRound = and(
  eq(expenseRounds.expenseId, approvalSteps.expenseId),
  eq(expenseRounds.round, approvalSteps.round),
);
