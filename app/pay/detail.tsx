"use client";

/** 고른 한 건: 계좌와 계산 근거, 돌려보내기 또는 지급 취소. */
import { useState } from "react";
import { hasText } from "../../src/flow/input";
import type { PaidRow, PayRow } from "../../src/flow/pay-screen";
import { cancelPayment, revealAccount, sendBackExpense } from "../actions";
import { Amount } from "../expenses/my-list";
import { shortDate } from "../expenses/view";
import { PanelHead } from "../panel-head";
import { ReasonField } from "../reason-field";
import { useAction } from "../use-action";

type Props = {
  row: PayRow | PaidRow;
  onClose: () => void;
  onDone: (text: string) => void;
  /** 지급할 건이면 이 건만 바로 확인하러 간다(폰). */
  onPayOne?: () => void;
};

export function PayDetail({ row, onClose, onDone, onPayOne }: Props) {
  const { busy, message, setMessage, run } = useAction();
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState("");
  const [account, setAccount] = useState("");
  const paid = "payDate" in row;
  const name = paid ? "지급 취소" : "돌려보내기";

  const reveal = () =>
    run(
      () => revealAccount({ expenseId: row.id }),
      ({ data }) => setAccount(`${data.bank} ${data.accountNo} (${data.holder})`),
    );

  const undo = () => {
    if (!asking) return setAsking(true);
    if (!hasText(reason)) return setMessage("사유를 적어 주세요.");
    const input = { expenseId: row.id, version: row.version, reason };
    void run(
      () => (paid ? cancelPayment(input) : sendBackExpense(input)),
      () => onDone(paid ? "지급을 취소했어요" : "돌려보냈어요"),
    );
  };

  return (
    <div className="panel">
      <PanelHead
        hint={paid ? `${row.docNo} · ${shortDate(row.payDate)} 지급` : row.docNo}
        title={row.title}
        onClose={onClose}
      />

      <div className="panel-body">
        <section className="facts">
          <Amount item={row} />
          <dl>
            <dt>받는 분</dt>
            <dd>{row.payeeName}</dd>
            <dt>계좌</dt>
            <dd>
              {account || `${row.bank} ${row.account}`}{" "}
              {!account && (
                <button type="button" className="link" disabled={busy} onClick={reveal}>
                  전체 보기
                </button>
              )}
            </dd>
          </dl>
        </section>
      </div>

      <div className="actions decide">
        {asking && <ReasonField label={`${name} 사유`} value={reason} onChange={setReason} />}
        {message && (
          <p className="error" role="alert">
            {message}
          </p>
        )}
        {onPayOne && (
          <button type="button" className="btn btn-primary pay-one" onClick={onPayOne}>
            이 건만 지급
          </button>
        )}
        <button type="button" className="btn danger" disabled={busy} onClick={undo}>
          {asking ? `${name} 확정` : name}
        </button>
        {asking && (
          <button
            type="button"
            className="link"
            onClick={() => {
              setAsking(false);
              setMessage("");
            }}
          >
            그만두기
          </button>
        )}
      </div>
    </div>
  );
}
