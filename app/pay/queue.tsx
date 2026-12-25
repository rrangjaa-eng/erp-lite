"use client";

/** 지급할 것(은행별 묶음, 여러 건 고르기)과 지급한 것의 표. 폰에서는 카드. */
import type { KeyboardEvent, ReactNode } from "react";
import type { PaidRow, PayRow } from "../../src/flow/pay-screen";
import { wonText } from "../../src/money/formula";
import { sumWon } from "../../src/money/types";
import { Amount } from "../expenses/my-list";
import { shortDate } from "../expenses/view";
import type { Selection } from "../settings/list-screen";

/** 낼 때 저장한 세금: 더하는 부가세, 떼는 원천징수, 따로 내는 대납. */
const taxText = (row: PayRow) =>
  [
    row.vat ? `+${wonText(row.vat)}` : "",
    row.withholding ? `−${wonText(row.withholding)}` : "",
    row.companyBorne ? `대납 ${wonText(row.companyBorne)}` : "",
  ]
    .filter(Boolean)
    .join(" ") || "0원";

/** ↑↓ 로 줄을 옮긴다. */
function onArrows(event: KeyboardEvent<HTMLTableSectionElement>) {
  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  if (!step) return;
  const names = [...event.currentTarget.querySelectorAll<HTMLElement>(".row-name")];
  const next = names[names.indexOf(event.target as HTMLElement) + step];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

function Pick(props: { label: string; checked: boolean; onChange: () => void }) {
  return (
    <label className="pick" onClick={(event) => event.stopPropagation()}>
      <input
        type="checkbox"
        aria-label={props.label}
        checked={props.checked}
        onChange={props.onChange}
      />
    </label>
  );
}

type RowProps = {
  row: PayRow | PaidRow;
  rowKey: string;
  selection: Selection<string>;
  onOpen: (key: string) => void;
  pick?: ReactNode;
};

function Row({ row, rowKey, selection, onOpen, pick }: RowProps) {
  const paid = "payDate" in row;
  return (
    <tr
      aria-selected={selection.open && selection.selected === rowKey}
      onClick={() => onOpen(rowKey)}
    >
      {!paid && <td className="col-check">{pick}</td>}
      <td className="col-no">{row.docNo}</td>
      <td className="col-name">
        <button
          type="button"
          className="row-name"
          ref={(el) => {
            if (el) selection.rows.current.set(rowKey, el);
            else selection.rows.current.delete(rowKey);
          }}
        >
          {row.title}
        </button>
      </td>
      <td className="col-payee">{row.payeeName}</td>
      <td className="col-account">
        {row.bank} {row.account}
      </td>
      {paid ? (
        <td className="col-date">{shortDate(row.payDate)} 지급</td>
      ) : (
        <>
          <td className="col-supply">{wonText(row.supplyKrw)}</td>
          <td className="col-tax">{taxText(row)}</td>
        </>
      )}
      <td className="col-money" onClick={(event) => event.stopPropagation()}>
        <Amount item={row} />
      </td>
    </tr>
  );
}

type ListProps = { selection: Selection<string>; onOpen: (key: string) => void };

export function Queue(
  props: ListProps & {
    rows: PayRow[];
    excluded: ReadonlySet<number>;
    /** 이 건들을 고르거나(true) 뺀다. */
    onPick: (ids: number[], on: boolean) => void;
  },
) {
  const { rows, excluded, onPick, selection, onOpen } = props;
  const banks = [...new Set(rows.map((r) => r.bank))];
  const all = (list: PayRow[]) => list.every((r) => !excluded.has(r.id));
  const toggle = (list: PayRow[]) => () =>
    onPick(
      list.map((r) => r.id),
      !all(list),
    );
  return (
    <div className="list">
      <table>
        <thead>
          <tr>
            <th className="col-check">
              <Pick label="모두 고르기" checked={all(rows)} onChange={toggle(rows)} />
            </th>
            <th className="col-no">번호</th>
            <th className="col-name">제목</th>
            <th className="col-payee">받는 곳</th>
            <th className="col-account">계좌</th>
            <th className="col-supply">공급가</th>
            <th className="col-tax">부가세(+)·원천(−)</th>
            <th className="col-money">지급액</th>
          </tr>
        </thead>
        {banks.map((bank) => {
          const list = rows.filter((r) => r.bank === bank);
          return (
            <tbody key={bank} onKeyDown={onArrows}>
              <tr className="group">
                <td className="col-check">
                  <Pick label={`${bank} 모두`} checked={all(list)} onChange={toggle(list)} />
                </td>
                <td className="col-no" />
                <td className="col-name">
                  {bank} · {list.length}건
                </td>
                <td className="col-payee" />
                <td className="col-account" />
                <td className="col-supply" />
                <td className="col-tax" />
                <td className="col-money">{wonText(sumWon(list.map((r) => r.payable)))}</td>
              </tr>
              {list.map((row) => (
                <Row
                  key={row.id}
                  row={row}
                  rowKey={`q:${row.id}`}
                  selection={selection}
                  onOpen={onOpen}
                  pick={
                    <Pick
                      label={`${row.title} 고르기`}
                      checked={!excluded.has(row.id)}
                      onChange={toggle([row])}
                    />
                  }
                />
              ))}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}

type PaidProps = ListProps & { rows: PaidRow[]; total: number };

export function Paid({ rows, total, selection, onOpen }: PaidProps) {
  return (
    <section className="paid">
      <h2>지급한 것 {total}건</h2>
      <div className="list">
        <table>
          <thead>
            <tr>
              <th className="col-no">번호</th>
              <th className="col-name">제목</th>
              <th className="col-payee">받는 곳</th>
              <th className="col-account">계좌</th>
              <th className="col-date">지급일</th>
              <th className="col-money">지급액</th>
            </tr>
          </thead>
          <tbody onKeyDown={onArrows}>
            {rows.map((row) => (
              <Row
                key={row.id}
                row={row}
                rowKey={`p:${row.id}`}
                selection={selection}
                onOpen={onOpen}
              />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
