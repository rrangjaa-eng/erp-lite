/** 결재 줄: 끝난 칸은 빨간 도장, 지금 차례는 진한 점선, 그 뒤는 옅은 점선. */
type Step = {
  seq: number;
  isPay: boolean;
  label: string;
  name: string;
  done?: boolean;
  current?: boolean;
};

const STATE = { done: "끝", now: "지금 차례", wait: "기다림" } as const;

export function Steps({ steps }: { steps: readonly Step[] }) {
  return (
    <ol className="steps">
      {steps.map((step, i) => {
        const state = step.done ? "done" : step.current ? "now" : "wait";
        return (
          <li key={step.seq} className={`step ${state}${step.isPay ? " pay" : ""}`}>
            <span className="seal" role="img" aria-label={`${i + 1}단계 ${STATE[state]}`}>
              {step.done ? step.name.slice(0, 1) : i + 1}
            </span>
            <span className="who">
              {step.label}
              {/* 지급 칸은 누가 보낼지보다 「지급」이면 된다. */}
              {step.label !== "지급" && <span>{step.name}</span>}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
