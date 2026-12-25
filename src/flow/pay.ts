/** 지급 미리보기(지출 §5-2): 지급일 기준으로 셈만 하고 아무것도 쓰지 않는다. */
import type { Tx } from "../../db/client";
import type { TaxResult } from "../money/tax";
import type { Clock } from "../time";
import { expectedOf, storedAmounts, taxFor, type Expected } from "./amounts";
import { AppError, result, type ErrorCode } from "./errors";
import { assertPayDate, assertRateStarted } from "./input";
import { lookup } from "./machine";
import { can, type Actor } from "./permissions";
import { loadExpense } from "./transition";

type Difference = Record<"vat" | "withholding" | "companyBorne" | "payable", number>;

export type PreviewItem =
  | {
      expenseId: number;
      ok: true;
      version: number;
      /** 지급할 때 그대로 돌려보낼 값 */
      expected: Expected;
      /** 낼 때 저장한 값 */
      submitted: TaxResult;
      /** 지급일 값 − 낼 때 값 */
      diff: Difference;
      formula: string;
      payableNow: boolean;
      blockedBy: ErrorCode | null;
    }
  | { expenseId: number; ok: false; code: ErrorCode };

/** 지급할 때와 같은 순서·같은 함수(transition 의 pay)로 셈한다. */
async function previewOne(tx: Tx, who: Actor, clock: Clock, expenseId: number, payDate: string) {
  const { actor, expense, round, facts } = await loadExpense(tx, who, expenseId);
  lookup(expense.status, "pay");
  const denied = can(actor, "pay", facts);
  if (denied) throw new AppError(denied);
  const submitted = round!;
  const { tax, inputs } = await taxFor(tx, submitted, payDate);
  const blocked = await result(async () => {
    assertPayDate(payDate, submitted.submittedAt, clock);
    assertRateStarted(inputs.rateDate, clock);
  });
  const stored = storedAmounts(submitted) as TaxResult;
  const diff: Difference = {
    vat: tax.vat - stored.vat,
    withholding: tax.withholding - stored.withholding,
    companyBorne: tax.companyBorne - stored.companyBorne,
    payable: tax.payable - stored.payable,
  };
  return {
    version: expense.version,
    expected: expectedOf(submitted.round, payDate, inputs, tax),
    submitted: stored,
    diff,
    formula: tax.formula,
    payableNow: blocked.ok,
    blockedBy: blocked.ok ? null : blocked.code,
  };
}

export async function payPreview(
  tx: Tx,
  who: Actor,
  clock: Clock,
  { expenseIds, payDate }: { expenseIds: number[]; payDate: string },
): Promise<PreviewItem[]> {
  const items: PreviewItem[] = [];
  for (const expenseId of expenseIds) {
    const done = await result(() => previewOne(tx, who, clock, expenseId, payDate));
    items.push(
      done.ok
        ? { expenseId, ok: true, ...done.data }
        : { expenseId, ok: false, code: done.code },
    );
  }
  return items;
}
