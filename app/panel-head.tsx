/** 상세 패널의 머리: 작은 설명 + 제목 + (폰 시트) 닫기. */
import type { ReactNode } from "react";

export function PanelHead(props: { hint: ReactNode; title: string; onClose: () => void }) {
  return (
    <div className="panel-head">
      <div>
        <p className="hint">{props.hint}</p>
        <h2 tabIndex={-1}>{props.title}</h2>
      </div>
      <button type="button" className="btn close" onClick={props.onClose}>
        닫기
      </button>
    </div>
  );
}
