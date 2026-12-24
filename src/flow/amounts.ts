import type { Tx } from "../../db/client";
import type { expenses, payments } from "../../db/schema";
import { computeTax, type Rates, type TaxRule } from "../money/tax";
import { MoneyError, won } from "../money/types";
import { AppError } from "./errors";
import { ratesOn } from "./rates";

type Expense = typeof expenses.$inferSelect;

const RATE_KEY: Record<TaxRule, keyof Rates | null> = {
  none: null,
  vat_added: "vat",
  withholding: "withholding",
  company_borne: "companyBorne",
};

/** 부가세는 증빙일, 원천징수·회사 대납은 지급일 세율. 계산은 computeTax 하나. */
export async function taxFor(tx: Tx, e: Expense, payDate: string) {
  const rates = { ...(await ratesOn(tx, payDate)), vat: (await ratesOn(tx, e.evidenceDate)).vat };
  const key = RATE_KEY[e.taxRule];
  const inputs = {
    taxRule: e.taxRule,
    rate: key && rates[key],
    recipients: e.recipientCount,
    evidenceDate: e.evidenceDate,
    payDate,
  };
  try {
    const tax = computeTax(
      { supply: won(e.supplyKrw), rule: e.taxRule, recipients: e.recipientCount },
      rates,
    );
    return { tax, inputs };
  } catch (error) {
    // 입력·세율은 이미 검증했으므로 남는 것은 세금을 더해 상한을 넘는 경우다.
    if (error instanceof MoneyError) throw new AppError("INVALID_INPUT", "supplyKrw");
    throw error;
  }
}

/** 금액 정본: 살아 있는 지급이 있으면 그것, 없으면 미리보기. 둘 다 없으면 null. */
export function amountsOf(e: Expense & { payments: (typeof payments.$inferSelect)[] }) {
  const paid = e.payments.find((p) => p.cancelledAt === null);
  if (paid) {
    const { vat, withholding, companyBorne, payable, formula } = paid;
    return { vat, withholding, companyBorne, payable, formula };
  }
  if (e.previewPayable === null) return null;
  return {
    vat: e.previewVat!,
    withholding: e.previewWithholding!,
    companyBorne: e.previewCompanyBorne!,
    payable: e.previewPayable,
    formula: e.previewFormula!,
  };
}
