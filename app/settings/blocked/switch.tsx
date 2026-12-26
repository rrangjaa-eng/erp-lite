"use client";

/** 회사 규칙 「맡을 사람이 없으면 본인이 처리」. */
import type { BlockedScreen } from "../../../src/flow/blocked-screen";
import { previewSelfHandling, setSelfHandling } from "../actions";
import { Effects, useSave } from "../edit-panel";
import type { Saved } from "../list-screen";
import { nameMap } from "../text";
import { switchLines, switchRecord } from "./view";

type Props = {
  screen: BlockedScreen;
  enabled: boolean;
  onChange: (enabled: boolean) => void;
  onSaved: (saved: Saved) => void;
  onStale: () => void;
};

export function RuleSwitch({ screen, enabled, onChange, onSaved, onStale }: Props) {
  const { switch: current } = screen.f;
  const people = nameMap(screen.people);
  const dirty = enabled !== current.enabled;
  const form = useSave({
    input: { enabled, version: current.version },
    ready: dirty,
    preview: previewSelfHandling,
    save: setSelfHandling,
    lines: (preview) => switchLines(enabled, preview, people),
    onSaved,
    onStale,
  });
  const hint = screen.can.rules
    ? switchRecord(current, people)
    : [switchRecord(current, people), "'역할 관리' 능력이 있는 사람이 바꿀 수 있어요."]
        .filter(Boolean)
        .join(" · ");

  return (
    <section className="rule" aria-label="회사 규칙">
      <div>
        <label className="check">
          <input
            type="checkbox"
            checked={enabled}
            disabled={!screen.can.rules}
            onChange={(e) => onChange(e.target.checked)}
          />
          <strong>맡을 사람이 없으면 본인이 처리</strong>
        </label>
        <Effects error={form.error} lines={form.lines} hint={hint} />
      </div>
      {dirty && (
        <button
          type="button"
          className="btn btn-primary"
          disabled={form.disabled}
          onClick={form.submit}
        >
          {form.label}
        </button>
      )}
    </section>
  );
}
