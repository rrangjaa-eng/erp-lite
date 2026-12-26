"use client";

import Link from "next/link";
import { useState } from "react";
import type { MyExpense, MyScreen } from "../../src/flow/expense-screen";
import { wonText } from "../../src/money/formula";
import { Steps } from "./steps";
import { shortDate, statusText } from "./view";

/** 금액을 누르면 낼 때 저장한 계산식이 보인다. */
export function Amount({
  item,
}: {
  item: Pick<MyExpense, "payable" | "supplyKrw" | "formula">;
}) {
  const [open, setOpen] = useState(false);
  if (item.payable === null) {
    return <span className="amount">{wonText(item.supplyKrw)}</span>;
  }
  return (
    <>
      <button
        type="button"
        className="amount"
        aria-expanded={open}
        title="계산 근거 보기"
        onClick={() => setOpen(!open)}
      >
        {wonText(item.payable)}
      </button>
      {open && <p className="formula">계산: {item.formula}</p>}
    </>
  );
}

function Returned({ item }: { item: MyExpense }) {
  return (
    <section className="returned">
      <span className="stamp-back" aria-hidden="true">
        반
      </span>
      <div className="returned-body">
        <h2 className="row-title">{item.title}</h2>
        <Amount item={item} />
        {item.returned && (
          <p className="reason">
            {item.returned.label} {item.returned.name}: {item.returned.reason}
          </p>
        )}
      </div>
      <Link className="btn" href={`/expenses/${item.id}`}>
        고쳐서 다시 내기
      </Link>
    </section>
  );
}

function Row({ item }: { item: MyExpense }) {
  const sent = item.submittedOn ? ` · ${shortDate(item.submittedOn)} 제출` : "";
  return (
    <li className={`row ${item.status}`}>
      <div className="row-name">
        <h3 className="row-title">{item.title}</h3>
        <p className="row-sub">
          {item.payeeName}
          {sent}
        </p>
      </div>
      <div className="row-money">
        <Amount item={item} />
        <p className={`status ${item.status}`}>{statusText(item.status, item.steps)}</p>
      </div>
      {item.stage === "writing" ? (
        <div className="row-side">
          <Link className="btn" href={`/expenses/${item.id}`}>
            이어 쓰기
          </Link>
        </div>
      ) : (
        <Steps steps={item.steps} />
      )}
    </li>
  );
}

function Group({ title, note, items }: { title: string; note?: string; items: MyExpense[] }) {
  if (items.length === 0) return null;
  return (
    <section className="card-group">
      <header className="group-head">
        <h2>{title}</h2>
        {note && <p>{note}</p>}
      </header>
      <ul>
        {items.map((item) => (
          <Row key={item.id} item={item} />
        ))}
      </ul>
    </section>
  );
}

export function MyList({ items, going: goingCount, returned: returnedCount, paid }: MyScreen) {
  const [showPaid, setShowPaid] = useState(false);
  const of = (stage: MyExpense["stage"]) => items.filter((item) => item.stage === stage);
  const returned = of("returned");
  const drafts = of("writing");
  const going = of("going");
  const write = (
    <Link className="btn btn-primary write" href="/expenses/new">
      + 새 지출결의
    </Link>
  );

  return (
    <div className="screen">
      <div className="screen-scroll">
        <div className="page">
          <div className="page-head">
            <div>
              <h1>내 지출결의</h1>
              <p className="lead">
                진행 중 {goingCount}건 · 돌려받은 것 {returnedCount}건 · 이번 달 입금 끝{" "}
                {paid.thisMonth}건
              </p>
            </div>
            {write}
          </div>
          {returned.map((item) => (
            <Returned key={item.id} item={item} />
          ))}
          <Group title="작성 중" items={drafts} />
          <Group title="진행 중" note="어디까지 왔는지 도장으로 보여요" items={going} />
          {items.length === 0 && <p className="empty">아직 쓴 지출결의가 없어요.</p>}
          {paid.count > 0 && (
            <>
              <p className="paid-line">
                입금 끝 {paid.count}건 · {wonText(BigInt(paid.total))}{" "}
                <button
                  type="button"
                  className="link"
                  aria-expanded={showPaid}
                  onClick={() => setShowPaid(!showPaid)}
                >
                  {showPaid ? "접기" : "보기"}
                </button>
              </p>
              {showPaid && <Group title="입금 끝" items={of("done")} />}
            </>
          )}
        </div>
      </div>
      <div className="screen-bar">{write}</div>
    </div>
  );
}
