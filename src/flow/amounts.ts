import type { Tx } from "../../db/client";
import type { expenseRounds, expenses, payments } from "../../db/schema";
import { computeTax } from "../money/tax";
import { MoneyError, won } from "../money/types";
import { AppError } from "./errors";
import { IN_FLIGHT } from "./machine";
import { taxParamsOn } from "./tax-params";

type Taxed = Pick<
  typeof expenses.$inferSelect,
  "taxKindId" | "supplyKrw" | "recipientCount" | "evidenceDate"
>;

/** 지급일(낼 때는 오늘) 기준 세금. 계산은 computeTax 하나. */
export async function taxFor(tx: Tx, e: Taxed, payDate: string) {
  const { taxKindId, supplyKrw: supply, recipientCount: recipients, evidenceDate } = e;
  const found = await taxParamsOn(tx, taxKindId, { evidenceDate, payDate });
  const { rateDate, ...kind } = found;
  const inputs = { taxKindId, ...kind, supply, recipients, evidenceDate, payDate, rateDate };
  try {
    const tax = computeTax({ supply: won(supply), recipients }, kind.params);
    return { tax, inputs };
  } catch (error) {
    // 입력·세율은 이미 검증했으므로 남는 것은 세금을 더해 상한을 넘는 경우다.
    if (error instanceof MoneyError) throw new AppError("INVALID_INPUT", "supplyKrw");
    throw error;
  }
}

type Stored = Pick<
  typeof expenseRounds.$inferSelect,
  "vat" | "withholding" | "companyBorne" | "payable" | "formula"
>;

export const storedAmounts = ({ vat, withholding, companyBorne, payable, formula }: Stored) => ({
  vat,
  withholding,
  companyBorne,
  payable,
  formula,
});

/** 금액 정본: 살아 있는 지급, 없으면 결재 중인 회차의 값. 그 밖(초안·반려)은 null. */
export function amountsOf(
  status: (typeof expenses.$inferSelect)["status"],
  round: Stored | undefined,
  paid: readonly (typeof payments.$inferSelect)[],
) {
  const live = paid.find((p) => p.cancelledAt === null);
  if (live) return storedAmounts(live);
  const inFlight: readonly string[] = IN_FLIGHT;
  return round && inFlight.includes(status) ? storedAmounts(round) : null;
}
