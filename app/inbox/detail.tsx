"use client";

/** 고른 한 건: 금액과 근거, 증빙, 결재 줄, 회차 기록, 결정. */
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { hasText } from "../../src/flow/input";
import type { InboxDetail, InboxRow } from "../../src/flow/inbox-screen";
import {
  approveExpense,
  cancelApproval,
  loadInboxDetail,
  reassignExpense,
  rejectExpense,
  sendBackExpense,
} from "../actions";
import { Amount } from "../expenses/my-list";
import { Steps } from "../expenses/steps";
import { failText, shortDate } from "../expenses/view";
import type { useToast } from "../settings/list-screen";

type Props = {
  row: InboxRow;
  toast: ReturnType<typeof useToast>;
  onClose: () => void;
  onDecided: () => void;
};

/** 사유를 적어야 하는 결정의 이름. 둘 다 작성자에게 돌아간다. */
const RETURNS = { reject: "반려", send_back: "돌려보내기" } as const;

export function Detail({ row, toast, onClose, onDecided }: Props) {
  const router = useRouter();
  const [found, setFound] = useState<InboxDetail | null>(null);
  const [message, setMessage] = useState("");
  const [asking, setAsking] = useState<"reason" | "to" | null>(null);
  const [reason, setReason] = useState("");
  const [toUserId, setToUserId] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    loadInboxDetail({ expenseId: row.id }).then(
      (done) => {
        if (!live) return;
        if (done.ok) setFound(done.data);
        else setMessage(failText(done));
      },
      () => live && setMessage("연결이 끊겼어요. 다시 골라 주세요."),
    );
    return () => {
      live = false;
    };
  }, [row.id]);

  async function run<T extends { ok: boolean; code?: string }>(
    action: () => Promise<T>,
    after: (done: Extract<T, { ok: true }>) => void,
  ) {
    setBusy(true);
    setMessage("");
    try {
      const done = await action();
      if (done.ok) {
        after(done as Extract<T, { ok: true }>);
        onDecided();
      } else setMessage(failText({ code: done.code! }));
      router.refresh();
    } catch {
      setMessage("연결이 끊겼어요. 다시 눌러 주세요.");
    } finally {
      setBusy(false);
    }
  }

  const ref = found && { expenseId: found.id, version: found.version };
  const back = found?.actions.includes("send_back") ? "send_back" : "reject";

  const approve = () =>
    run(
      () => approveExpense(ref),
      (done) => {
        const { id: expenseId, version } = done.data;
        toast.offer("승인했어요", async () => {
          const undone = await cancelApproval({ expenseId, version });
          toast.say(undone.ok ? "승인을 되돌렸어요" : failText(undone));
          router.refresh();
        });
      },
    );

  const sendReturn = () => {
    if (asking !== "reason") return setAsking("reason");
    if (!hasText(reason)) return setMessage("사유를 적어 주세요.");
    const act = () =>
      back === "reject"
        ? rejectExpense({ ...ref, comment: reason })
        : sendBackExpense({ ...ref, reason });
    void run(act, () => toast.say(`${back === "reject" ? "반려했어요" : "돌려보냈어요"}`));
  };

  const reassign = () => {
    if (asking !== "to") return setAsking("to");
    if (!toUserId) return setMessage("넘겨받을 사람을 골라 주세요.");
    void run(
      () => reassignExpense({ ...ref, toUserId }),
      () => toast.say("담당을 넘겼어요"),
    );
  };

  return (
    <div className="panel">
      <div className="panel-head">
        <div>
          <p className="hint">
            {row.docNo} · {row.authorName} · {shortDate(row.submittedOn)} 제출
          </p>
          <h2>{row.title}</h2>
        </div>
        <button type="button" className="btn close" onClick={onClose}>
          닫기
        </button>
      </div>

      <div className="panel-body">
        {!found && <p className="empty">{message || "불러오고 있어요"}</p>}
        {found && (
          <>
            <section className="facts">
              <Amount item={found} />
              <dl>
                <dt>받는 분</dt>
                <dd>
                  {found.payeeName} · {found.account}
                </dd>
                <dt>분류</dt>
                <dd>
                  {found.categoryName} · {row.taxName}
                </dd>
                <dt>증빙일</dt>
                <dd>{found.evidenceDate}</dd>
                <dt>팀</dt>
                <dd>{found.teamName}</dd>
              </dl>
              <ul className="evidence">
                {found.files.map((file) => (
                  <li key={file.id}>
                    {file.fileName === null ? (
                      "계좌 증빙"
                    ) : (
                      <a className="link" href={`/api/evidence/${file.id}`}>
                        {file.fileName}
                      </a>
                    )}
                  </li>
                ))}
                {found.files.length === 0 && <li className="hint">증빙이 없어요</li>}
              </ul>
            </section>
            <section className="trail">
              <Steps steps={found.steps} />
              {found.history.map((round) => (
                <div key={round.round} className="round">
                  <h3>{round.round}회차</h3>
                  <ol>
                    {round.entries.map((entry, i) => (
                      <li key={i}>
                        <span>{entry.text}</span>
                        <span className="hint">{shortDate(entry.on)}</span>
                        {entry.reason && <p className="error">{entry.reason}</p>}
                      </li>
                    ))}
                  </ol>
                </div>
              ))}
            </section>
          </>
        )}
      </div>

      {found && (
        <div className="actions decide">
          {asking === "reason" && (
            <label className="field">
              <span>{RETURNS[back]} 사유</span>
              <textarea
                className="control"
                rows={2}
                maxLength={1000}
                value={reason}
                autoFocus
                onChange={(event) => setReason(event.target.value)}
              />
            </label>
          )}
          {asking === "to" && (
            <label className="field">
              <span>넘겨받을 사람</span>
              <select
                className="control"
                value={toUserId}
                autoFocus
                onChange={(event) => setToUserId(event.target.value)}
              >
                <option value="">고르기</option>
                {found.candidates.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          {message && (
            <p className="error" role="alert">
              {message}
            </p>
          )}
          {found.actions.includes("approve") && (
            <button type="button" className="btn btn-primary" disabled={busy} onClick={approve}>
              <span className="stamp-mini" aria-hidden="true">
                인
              </span>
              승인
            </button>
          )}
          {found.actions.includes(back) && (
            <button
              type="button"
              className={back === "reject" ? "btn danger" : "btn"}
              disabled={busy}
              onClick={sendReturn}
            >
              {asking === "reason" ? `${RETURNS[back]} 보내기` : RETURNS[back]}
            </button>
          )}
          {found.actions.includes("reassign") && (
            <button type="button" className="btn" disabled={busy} onClick={reassign}>
              {asking === "to" ? "이 사람에게 넘기기" : "넘기기"}
            </button>
          )}
          {asking && (
            <button
              type="button"
              className="link"
              onClick={() => {
                setAsking(null);
                setMessage("");
              }}
            >
              취소
            </button>
          )}
        </div>
      )}
    </div>
  );
}
