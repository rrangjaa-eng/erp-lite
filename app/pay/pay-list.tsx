"use client";

import { useState } from "react";
import type { PayScreen } from "../../src/flow/pay-screen";
import { wonText } from "../../src/money/formula";
import { sumWon } from "../../src/money/types";
import { payManyExpenses, previewPayment } from "../actions";
import { failText } from "../expenses/view";
import { useSelection, useToast } from "../settings/list-screen";
import { useAction } from "../use-action";
import { PayDetail } from "./detail";
import { checkFor, validCheck, type Check } from "./preview-check";
import { Paid, Queue } from "./queue";
import { Checked, ready, Sums } from "./tally";

export function PayList({ data }: { data: PayScreen }) {
  const { today, queue, paid, counts } = data;
  const selection = useSelection<string>("none");
  const toast = useToast();
  const { busy, message, setMessage, run } = useAction();
  const [excluded, setExcluded] = useState<ReadonlySet<number>>(new Set());
  const [payDate, setPayDate] = useState(today);
  const [answer, setCheck] = useState<Check | null>(null);

  const chosen = queue.filter((r) => !excluded.has(r.id));
  const chosenIds = chosen.map((r) => r.id);
  // 지금 고른 것·지급일에 대한 답만 보이고 확정된다.
  const check = validCheck(answer, chosenIds, payDate);
  const current = selection.open
    ? (queue.find((r) => `q:${r.id}` === selection.selected) ??
      paid.find((r) => `p:${r.id}` === selection.selected))
    : undefined;

  /** 고른 것이나 지급일이 바뀌면 확인한 예상액은 버린다. */
  const change = () => {
    setCheck(null);
    setMessage("");
  };

  const pick = (ids: number[], on: boolean) => {
    change();
    const next = new Set(excluded);
    for (const id of ids) {
      if (on) next.delete(id);
      else next.add(id);
    }
    setExcluded(next);
  };

  const open = (key: string) => {
    change();
    selection.choose(key);
    selection.focusInPanel("h2");
  };

  const preview = (expenseIds: number[]) => {
    selection.setOpen(false);
    void run(
      () => previewPayment({ expenseIds, payDate }),
      (done) => setCheck(checkFor(expenseIds, payDate, done.data)),
    );
  };

  const pay = (seen: Check) => {
    const items = ready(seen).map(({ expenseId, version, expected }) => ({
      expenseId,
      version,
      expected,
    }));
    void run(
      () => payManyExpenses({ items, payDate: seen.payDate }),
      ({ data: results }) => {
        setCheck(null);
        const failed = results.flatMap((r) =>
          r.ok ? [] : [`${queue.find((q) => q.id === r.expenseId)?.title}: ${failText(r)}`],
        );
        setMessage(failed.join(" "));
        const done = results.length - failed.length;
        if (done) toast.say(`${done}건 지급 처리했어요`);
      },
    );
  };

  const sum = (amounts: number[]) => wonText(sumWon(amounts));
  const payable = check ? ready(check) : [];
  const primary = check
    ? {
        label: `${payable.length}건 지급 확정 · ${sum(payable.map((i) => i.expected.payable))}`,
        off: payable.length === 0,
        press: () => pay(check),
      }
    : {
        label: `${chosen.length}건 지급 처리 · ${sum(chosen.map((r) => r.payable))}`,
        off: chosen.length === 0 || !payDate,
        press: () => preview(chosenIds),
      };
  const why = !payDate ? "지급일을 골라 주세요." : chosen.length === 0 && "지급할 건을 골라 주세요.";

  const button = (
    <button
      type="button"
      className="btn btn-primary"
      disabled={busy || primary.off}
      onClick={primary.press}
    >
      {primary.label}
    </button>
  );
  const error = message && (
    <p className="error" role="alert">
      {message}
    </p>
  );

  return (
    <div className="pay screen">
      <div className="screen-scroll">
        <div className="title">
          <h1>지급</h1>
          <span className="count">승인 끝 {counts.queue}건 · 은행별 묶음</span>
          <label className="pay-date">
            지급일
            <input
              className="control"
              type="date"
              value={payDate}
              max={today}
              onChange={(event) => {
                change();
                setPayDate(event.target.value);
              }}
            />
          </label>
        </div>
        {queue.length === 0 ? (
          <p className="panel empty">지급할 것이 없어요.</p>
        ) : (
          <Queue
            rows={queue}
            excluded={excluded}
            onPick={pick}
            selection={selection}
            onOpen={open}
          />
        )}
        {paid.length > 0 && (
          <Paid rows={paid} total={counts.paid} selection={selection} onOpen={open} />
        )}
      </div>

      <div
        ref={selection.panel}
        className={current ? "row-detail detail open" : "row-detail detail"}
        onKeyDown={(event) => {
          if (event.key === "Escape") selection.close();
        }}
      >
        {current && (
          <PayDetail
            key={`${selection.selected}:${current.version}`}
            row={current}
            onClose={selection.close}
            onDone={(text) => {
              selection.setOpen(false);
              toast.say(text);
            }}
            onPayOne={
              "payDate" in current || !payDate
                ? undefined
                : () => {
                    setExcluded(new Set(queue.map((r) => r.id).filter((id) => id !== current.id)));
                    preview([current.id]);
                  }
            }
          />
        )}
      </div>

      <aside
        className={check ? "tally detail open" : "tally"}
        onKeyDown={(event) => {
          if (event.key === "Escape") change();
        }}
      >
        <div className="panel">
          <div className="panel-head">
            <h2>{check ? "지급 전 확인" : "대조"}</h2>
            <button type="button" className="btn close" onClick={change}>
              닫기
            </button>
          </div>
          <div className="panel-body">
            {check ? (
              <Checked check={check} rows={queue} />
            ) : (
              <Sums rows={chosen} money={chosen} count={chosen.length} />
            )}
          </div>
          <div className="actions">
            {error}
            {button}
            {!check && why && <p className="hint">{why}</p>}
            {check && (
              <button type="button" className="link" onClick={change}>
                그만두기
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* 확인 시트가 열리면 버튼은 시트의 것 하나만. */}
      {queue.length > 0 && !check && (
        <div className="screen-bar">
          {error}
          {button}
        </div>
      )}
      {toast.node}
    </div>
  );
}
