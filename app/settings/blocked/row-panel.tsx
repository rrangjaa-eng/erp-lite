"use client";

/** 고른 줄 아래의 칸: 넘기기, 요청 승인·거절, 또는 고칠 화면으로. */
import Link from "next/link";
import { useState, useTransition } from "react";
import type { BlockedScreen } from "../../../src/flow/blocked-screen";
import { decideRequest, reassignStep } from "../actions";
import { EditPanel, Effects } from "../edit-panel";
import { errorText, nameMap } from "../text";
import { dayText, type Row } from "./view";

type Props = {
  screen: BlockedScreen;
  row: Row;
  /** 다른 곳에 주 버튼이 있으면 여기는 보통 버튼. */
  quiet: boolean;
  onDone: (text: string) => void;
  onStale: () => void;
  onClose: () => void;
};

export function RowPanel(props: Props) {
  const { screen, row, quiet, onDone, onStale, onClose } = props;
  const people = nameMap(screen.people);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  const receivers = row.kind === "stuck" ? row.step.receivers : [];
  const [toUserId, setTo] = useState(receivers[0]);
  const primary = quiet ? "btn" : "btn btn-primary";

  const run = (action: () => Promise<string | null>) =>
    start(async () => {
      setError(null);
      const failed = await action();
      if (failed === null) return;
      setError(failed);
      onStale();
    });

  const fix = row.fix && (
    <Link className={row.blocking ? primary : "btn"} href={row.fix.href}>
      {row.fix.label}
    </Link>
  );
  let title = row.who;
  let detail: string | null = null;
  let hint: string | null = null;
  let actions = fix;
  let submit: (() => void) | undefined;
  let field = null;

  if (row.kind === "cannot") {
    hint = row.hint ?? (row.fix ? null : "고치려면 사람·팀 관리 권한이 필요해요.");
  }

  if (row.kind === "stuck") {
    const { step } = row;
    detail = `${people.get(step.authorId)}님이 낸 건이에요.`;
    hint = !step.current
      ? "아직 이 단계 차례가 아니에요. 차례가 되면 넘길 수 있어요."
      : !step.canReassign
        ? "'지출 관리' 능력이 있고 작성자가 아닌 사람이 넘길 수 있어요."
        : receivers.length === 0
          ? "넘겨받을 수 있는 사람이 없어요."
          : null;
    if (step.canReassign && receivers.length > 0) {
      field = (
        <label className="field">
          <span>넘겨받을 사람</span>
          <select className="control" value={toUserId} onChange={(e) => setTo(Number(e.target.value))}>
            {receivers.map((id) => (
              <option key={id} value={id}>
                {people.get(id)}
              </option>
            ))}
          </select>
        </label>
      );
      submit = () =>
        run(async () => {
          const { expenseId, version } = step;
          const done = await reassignStep({ expenseId, version, toUserId });
          if (!done.ok) return errorText(done.code, done.field);
          onDone(`${people.get(toUserId!)}님에게 넘겼어요`);
          return null;
        });
      actions = (
        <button type="submit" className={primary} disabled={busy}>
          넘기기
        </button>
      );
    }
  }

  if (row.kind === "request") {
    const { requestId, requestedBy, createdAt, reason } = row.request;
    const mine = requestedBy === screen.me;
    const blocked = mine || !screen.can.rules;
    title = `${row.who}의 요청`;
    detail = [dayText(createdAt), reason].filter(Boolean).join(" · ");
    hint = mine
      ? "내가 올린 요청은 다른 관리자가 승인해요."
      : !screen.can.rules
        ? "'역할 관리' 능력이 있는 사람이 승인할 수 있어요."
        : null;
    const decide = (decision: "approve" | "reject") =>
      run(async () => {
        const done = await decideRequest({ requestId, decision });
        if (!done.ok) return errorText(done.code, done.field);
        const said = { approved: "승인했어요", rejected: "거절했어요", expired: "만료된 요청이에요" };
        onDone(said[done.data.status]);
        return null;
      });
    submit = blocked ? undefined : () => decide("approve");
    actions = (
      <>
        <button type="button" className="btn" disabled={blocked || busy} onClick={() => decide("reject")}>
          거절
        </button>
        <button type="submit" className={primary} disabled={blocked || busy}>
          승인
        </button>
      </>
    );
  }

  return (
    <EditPanel
      title={title}
      onClose={onClose}
      onSubmit={submit}
      effects={<Effects error={error} hint={hint} />}
      actions={actions}
    >
      <p className="what">{row.text}</p>
      {detail && <p className="count">{detail}</p>}
      {field && <div className="fields">{field}</div>}
    </EditPanel>
  );
}
