"use client";

import { useEffect, useState, useTransition, type FormEvent, type KeyboardEvent } from "react";
import type { AdminResult } from "../../../src/flow/admin-action";
import type { PeopleScreen, Person } from "../../../src/flow/admin-queries";
import { previewPerson, savePerson } from "../actions";
import { errorText, previewLines, type Line } from "./view";

export type Saved = AdminResult | { status: "unchanged" };

/** 적는 동안 글자마다 묻지 않는다. */
const PREVIEW_DELAY_MS = 250;

type Props = {
  screen: PeopleScreen;
  /** null 이면 새 사람. */
  person: Person | null;
  onSaved: (saved: Saved) => void;
  onStale: () => void;
  /** 폰 시트 닫기. */
  onClose: () => void;
};

export function PersonForm({ screen, person, onSaved, onStale, onClose }: Props) {
  const { can, teams, roles, people, defaultRoleIds } = screen;
  const start = {
    name: person?.name ?? "",
    teamId: person?.teamId ?? teams[0]!.id,
    active: person?.active ?? true,
    roleIds: person?.roleIds ?? defaultRoleIds,
  };
  const [draft, setDraft] = useState(start);
  const [lines, setLines] = useState<Line[]>([]);
  const [needsApproval, setNeedsApproval] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();

  const dirty = JSON.stringify(draft) !== JSON.stringify(start);
  const named = draft.name.trim() !== "";
  const input = { userId: person?.id, version: person?.version, ...draft };
  const key = JSON.stringify(input);

  useEffect(() => {
    setError(null);
    setLines([]);
    setNeedsApproval(false);
    if (!dirty || !named) return;
    let stale = false;
    const timer = setTimeout(async () => {
      const done = await previewPerson(JSON.parse(key));
      if (stale) return;
      if (!done.ok) return setError(errorText(done.code, done.field));
      if (!done.data) return;
      const names = {
        people: new Map(people.map((p) => [p.id, p.name])),
        teams: new Map(teams.map((t) => [t.id, t.name])),
        target: draft.name.trim(),
      };
      setLines(previewLines(done.data, names));
      setNeedsApproval(done.data.needsApproval);
    }, PREVIEW_DELAY_MS);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
    // key 가 적은 내용 전부다.
  }, [key]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    startSaving(async () => {
      const done = await savePerson(input);
      if (done.ok) return onSaved(done.data);
      setError(errorText(done.code, done.field));
      if (done.code === "CONFLICT") onStale();
    });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      event.currentTarget.requestSubmit();
    }
  };

  const toggleRole = (id: number) =>
    setDraft((d) => ({
      ...d,
      roleIds: d.roleIds.includes(id) ? d.roleIds.filter((r) => r !== id) : [...d.roleIds, id],
    }));

  const reason = !named ? "이름을 적으면 저장할 수 있어요" : !dirty ? "바꾼 것이 없어요" : null;

  return (
    <form className="panel" onSubmit={submit} onKeyDown={onKeyDown} noValidate>
      <div className="panel-head">
        <h2>{person ? `${person.name}님` : "새 사람"}</h2>
        <button type="button" className="btn close" onClick={onClose}>
          닫기
        </button>
      </div>

      <div className="panel-body">
        <div className="fields">
          <label className="field">
            <span>이름</span>
            <input
              className="control"
              value={draft.name}
              maxLength={50}
              disabled={!can.people}
              autoComplete="off"
              onChange={(e) => setDraft({ ...draft, name: e.target.value })}
            />
          </label>
          <label className="field">
            <span>팀</span>
            <select
              className="control"
              value={draft.teamId}
              disabled={!can.people}
              onChange={(e) => setDraft({ ...draft, teamId: Number(e.target.value) })}
            >
              {teams.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
          </label>
          {person && (
            <label className="check">
              <input
                type="checkbox"
                checked={draft.active}
                disabled={!can.people}
                onChange={(e) => setDraft({ ...draft, active: e.target.checked })}
              />
              재직 중
            </label>
          )}
        </div>

        <fieldset className="roles" disabled={!can.roles}>
          <legend>역할</legend>
          {roles.map((role) => (
            <label key={role.id} className="control chip">
              <input
                type="checkbox"
                checked={draft.roleIds.includes(role.id)}
                onChange={() => toggleRole(role.id)}
              />
              {role.name}
            </label>
          ))}
        </fieldset>
      </div>

      <div className="actions">
        <div className="effects" aria-live="polite">
          {error && <p className="error">{error}</p>}
          {lines.map((line) => (
            <p key={line.text} className={line.tone === "warn" ? "warn" : undefined}>
              {line.text}
            </p>
          ))}
          {reason && <p className="hint">{reason}</p>}
        </div>
        <button type="submit" className="btn btn-primary" disabled={!dirty || !named || saving}>
          {needsApproval ? "승인 요청" : "저장"}
        </button>
      </div>
    </form>
  );
}
