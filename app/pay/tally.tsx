"use client";

/** 대조: 고른 건의 합계와, 지급 전에 지급일 기준 예상액을 확인하는 칸. */
import type { PayRow } from "../../src/flow/pay-screen";
import type { PreviewItem } from "../../src/flow/pay";
import { wonText } from "../../src/money/formula";
import { sumWon } from "../../src/money/types";
import { failText } from "../expenses/view";

export type Check = { payDate: string; items: PreviewItem[] };

/** 지금 지급할 수 있는 예상 줄. */
export const ready = (check: Check) =>
  check.items.flatMap((item) => (item.ok && item.payableNow ? [item] : []));

const signed = (amount: number) => `${amount > 0 ? "+" : "−"}${wonText(Math.abs(amount))}`;

type Money = Pick<PayRow, "vat" | "withholding" | "companyBorne" | "payable">;

export function Sums({ rows, money, count }: { rows: PayRow[]; money: Money[]; count: number }) {
  const total = (key: keyof Money) => wonText(sumWon(money.map((m) => m[key])));
  return (
    <dl className="sums">
      <dt>공급가 합계</dt>
      <dd>{wonText(sumWon(rows.map((r) => r.supplyKrw)))}</dd>
      <dt>+ 부가세</dt>
      <dd>{total("vat")}</dd>
      <dt>− 원천징수</dt>
      <dd>{total("withholding")}</dd>
      <dt className="total">= 보낼 돈 {count}건</dt>
      <dd className="total">{total("payable")}</dd>
      <dt>회사 대납 세금 (따로 냄)</dt>
      <dd>{total("companyBorne")}</dd>
    </dl>
  );
}

/** 지급일 기준 예상액. 낼 때와 다르거나 지금 못 보내는 건은 이유를 함께. */
export function Checked({ check, rows }: { check: Check; rows: PayRow[] }) {
  const items = ready(check);
  const chosen = items.flatMap((item) => rows.filter((r) => r.id === item.expenseId));
  return (
    <>
      <p className="hint">지급일 {check.payDate} 기준 예상액이에요.</p>
      <ul className="expected">
        {check.items.map((item) => {
          const row = rows.find((r) => r.id === item.expenseId);
          if (!row) return null;
          return (
            <li key={item.expenseId}>
              <span>{row.title}</span>
              {item.ok && <b>{wonText(item.expected.payable)}</b>}
              {!item.ok && <p className="error">{failText(item)}</p>}
              {item.ok && item.blockedBy && (
                <p className="error">{failText({ code: item.blockedBy })}</p>
              )}
              {item.ok && (item.diff.payable !== 0 || item.diff.companyBorne !== 0) && (
                <p className="changed">
                  낼 때보다 {item.diff.payable !== 0 && `지급액 ${signed(item.diff.payable)} `}
                  {item.diff.companyBorne !== 0 && `대납 ${signed(item.diff.companyBorne)}`}
                  <br />
                  {item.formula}
                </p>
              )}
            </li>
          );
        })}
      </ul>
      <Sums rows={chosen} money={items.map((item) => item.expected)} count={items.length} />
    </>
  );
}
