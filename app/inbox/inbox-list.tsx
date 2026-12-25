"use client";

import { useState } from "react";
import type { InboxRow } from "../../src/flow/inbox-screen";
import { wonText } from "../../src/money/formula";
import { sumWon } from "../../src/money/types";
import { Steps } from "../expenses/steps";
import { explain, shortDate } from "../expenses/view";
import { ListScreen, RowList, useSelection, useToast, type Column } from "../settings/list-screen";
import { Detail } from "./detail";

const columns: readonly Column<InboxRow>[] = [
  { head: "제목", className: "col-name", cell: (row) => row.title },
  { head: "결재", className: "col-steps", cell: (row) => <Steps steps={row.steps} /> },
  { head: "작성자", className: "col-author", cell: (row) => row.authorName },
  { head: "받는 곳", className: "col-payee", cell: (row) => row.payeeName },
  { head: "세금", className: "col-tax", cell: (row) => row.taxName },
  { head: "지급액", className: "col-money", cell: (row) => wonText(row.payable) },
  { head: "제출", className: "col-date", cell: (row) => shortDate(row.submittedOn) },
  // 아래 두 칸은 폰 카드에서만 보인다.
  {
    head: "",
    className: "col-who",
    cell: (row) => `${row.authorName} · ${shortDate(row.submittedOn)} 제출`,
  },
  {
    head: "",
    className: "col-explain",
    cell: (row) =>
      explain(row.method, row.supplyKrw, row.payeeName, row).map((part, i) =>
        part.strong ? <b key={i}>{part.text}</b> : part.text,
      ),
  },
];

export function InboxList({ rows }: { rows: InboxRow[] }) {
  const selection = useSelection<number | string>(rows[0]?.id ?? "none");
  const toast = useToast();
  // 처리해서 목록에서 빠지면 첫 건을 고른다.
  const [gone, setGone] = useState(0);
  const current = rows.find((row) => row.id === selection.selected) ?? rows[0] ?? null;
  const mine = rows.filter((row) => row.turn === "approve");
  const first = rows[0];

  const count = `내 차례 ${mine.length}건 · ${wonText(sumWon(mine.map((row) => row.payable)))}`;
  return (
    <div className="inbox">
      <ListScreen
        title="결재함"
        count={count}
        bar={
          first
            ? {
                label: "첫 건부터 보기",
                onPress: () => {
                  selection.choose(first.id);
                  selection.focusInPanel(".close");
                },
              }
            : null
        }
        list={
          rows.length === 0 ? (
            <p className="panel empty">결재할 것이 없어요.</p>
          ) : (
            <RowList
              rows={rows}
              rowKey={(row): number | string => row.id}
              columns={columns}
              current={current?.id ?? null}
              selection={selection}
            />
          )
        }
        detail={
          current && (
            <Detail
              key={`${current.id}:${current.version}:${gone}`}
              row={current}
              toast={toast}
              onClose={selection.close}
              onDecided={() => {
                selection.setOpen(false);
                setGone((n) => n + 1);
              }}
            />
          )
        }
        selection={selection}
        toast={toast.node}
      />
    </div>
  );
}
