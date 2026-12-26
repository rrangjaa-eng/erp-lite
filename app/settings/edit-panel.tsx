"use client";

/** 목록 아래 고치는 칸의 모양과, 저장 전 미리보기 → 저장의 한 흐름. */
import {
  useEffect,
  useState,
  useTransition,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import type { AdminPreview } from "../../src/flow/admin";
import type { Result } from "../../src/flow/errors";
import type { Saved } from "./list-screen";
import { errorText, type Line } from "./text";

/** 적는 동안 글자마다 묻지 않는다. */
const PREVIEW_DELAY_MS = 250;

type SaveProps<T> = {
  /** 서버에 보낼 것 전부. */
  input: T;
  /** 바꾼 것이 있고 보낼 수 있는가. */
  ready: boolean;
  preview: (input: T) => Promise<Result<AdminPreview | null>>;
  save: (input: T) => Promise<Result<Saved>>;
  lines: (preview: AdminPreview) => Line[];
  onSaved: (saved: Saved) => void;
  onStale: () => void;
};

export function useSave<T>(props: SaveProps<T>) {
  const { input, ready, preview, save, lines, onSaved, onStale } = props;
  const [found, setFound] = useState<{ lines: Line[]; needsApproval: boolean }>();
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const key = JSON.stringify(input);

  useEffect(() => {
    setError(null);
    setFound(undefined);
    if (!ready) return;
    let stale = false;
    const timer = setTimeout(async () => {
      const done = await preview(JSON.parse(key) as T);
      if (stale) return;
      if (!done.ok) return setError(errorText(done.code, done.field));
      if (!done.data) return;
      setFound({ lines: lines(done.data), needsApproval: done.data.needsApproval });
    }, PREVIEW_DELAY_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
    // key 가 적은 내용 전부다.
  }, [key, ready]);

  return {
    error,
    lines: found?.lines ?? [],
    label: found?.needsApproval ? "승인 요청" : "저장",
    disabled: !ready || saving,
    submit: () =>
      startSaving(async () => {
        const done = await save(input);
        if (done.ok) return onSaved(done.data);
        setError(errorText(done.code, done.field));
        if (done.code === "CONFLICT") onStale();
      }),
  };
}

export function Effects(props: { error?: string | null; lines?: Line[]; hint?: string | null }) {
  const { error, lines = [], hint } = props;
  return (
    <div className="effects" aria-live="polite">
      {error && <p className="error">{error}</p>}
      {lines.map((line) => (
        <p key={line.text} className={line.tone === "warn" ? "warn" : undefined}>
          {line.text}
        </p>
      ))}
      {hint && <p className="hint">{hint}</p>}
    </div>
  );
}

/** 적고 있는 것. 이름 칸은 꼭 있어야 저장할 수 있다. */
export function useDraft<T extends { name: string }>(start: T) {
  const [draft, setDraft] = useState(start);
  const dirty = JSON.stringify(draft) !== JSON.stringify(start);
  const named = draft.name.trim() !== "";
  return { draft, setDraft, dirty, named, ready: dirty && named };
}

/** 고치는 화면(사람·팀)의 저장 칸: 미리보기와 「저장」 하나. */
export function SavePanel(props: {
  title: string;
  onClose: () => void;
  form: ReturnType<typeof useSave>;
  hint: string | null;
  error?: string | null;
  children: ReactNode;
}) {
  const { title, onClose, form, hint, error, children } = props;
  return (
    <EditPanel
      title={title}
      onClose={onClose}
      onSubmit={form.submit}
      effects={<Effects error={form.error ?? error} lines={form.lines} hint={hint} />}
      actions={
        <button type="submit" className="btn btn-primary" disabled={form.disabled}>
          {form.label}
        </button>
      }
    >
      {children}
    </EditPanel>
  );
}

/** 저장 칸이 화면에서 받는 것. */
export type FormProps = {
  onSaved: (saved: Saved) => void;
  onStale: () => void;
  /** 폰 시트 닫기. */
  onClose: () => void;
};

/** 왜 지금 저장할 수 없는가. */
export const saveHint = (missing: string | null, dirty: boolean) =>
  missing ?? (dirty ? null : "바꾼 것이 없어요");

type PanelProps = {
  title: string;
  /** 폰 시트 닫기. */
  onClose: () => void;
  onSubmit?: () => void;
  children?: ReactNode;
  /** 아래 줄: 영향 미리보기와 버튼. */
  effects: ReactNode;
  actions: ReactNode;
};

export function EditPanel({ title, onClose, onSubmit, children, effects, actions }: PanelProps) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit?.();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.currentTarget.requestSubmit();
    }
  };

  return (
    <form className="panel" onSubmit={submit} onKeyDown={onKeyDown} noValidate>
      <div className="panel-head">
        <h2>{title}</h2>
        <button type="button" className="btn close" onClick={onClose}>
          닫기
        </button>
      </div>
      <div className="panel-body">{children}</div>
      <div className="actions">
        {effects}
        <div className="action-buttons">{actions}</div>
      </div>
    </form>
  );
}
