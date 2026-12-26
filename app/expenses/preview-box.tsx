import type { TaxRule } from "../../src/money/tax";
import { Steps } from "./steps";
import type { Shown } from "./use-preview";
import { explain, failText } from "./view";

type Props = { method: TaxRule | null; payee: string; preview: Shown; waiting: boolean };

/** 「얼마를 보내요」 설명과 「이렇게 결재돼요」 줄. 금액과 식은 서버가 셈한 것 그대로. */
export function PreviewBox({ method, payee, preview, waiting }: Props) {
  const found = preview && "data" in preview ? preview : null;
  const route = found?.data.route;
  const hint = waiting ? "셈하는 중이에요…" : "고르고 금액을 적으면 얼마를 보낼지 알려 드려요.";

  return (
    <div className="preview" aria-live="polite">
      <section className="explain">
        {preview && "error" in preview && <p className="error">{preview.error}</p>}
        {found && method ? (
          <>
            <p className="explain-text">
              {explain(method, found.supply, payee, found.data.tax).map((part, i) =>
                part.strong ? <strong key={i}>{part.text}</strong> : part.text,
              )}
            </p>
            <p className="formula">계산: {found.data.tax.formula}</p>
          </>
        ) : (
          !preview && <p className="hint">{hint}</p>
        )}
      </section>
      {route && (
        <section className="route">
          <h2>이렇게 결재돼요</h2>
          {route.ok ? (
            <>
              <Steps steps={route.steps} />
              <p className="route-line">
                {[
                  ...route.steps.filter((s) => !s.isPay).map((s) => `${s.label} ${s.name}`),
                  "입금",
                ].join(" → ")}
              </p>
            </>
          ) : (
            <p className="error">{failText({ code: route.reason })}</p>
          )}
        </section>
      )}
    </div>
  );
}
