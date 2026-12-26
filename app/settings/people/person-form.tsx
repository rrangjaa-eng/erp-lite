"use client";

import { useState, useTransition, type KeyboardEvent } from "react";
import type { PeopleScreen, Person } from "../../../src/flow/admin-queries";
import { previewPerson, savePerson, setPassword } from "../actions";
import { SavePanel, saveHint, useDraft, useSave, type FormProps } from "../edit-panel";
import { errorText, nameMap } from "../text";
import { previewLines } from "./view";

type Props = FormProps & {
  screen: PeopleScreen;
  /** null 이면 새 사람. */
  person: Person | null;
};

export function PersonForm({ screen, person, onSaved, onStale, onClose }: Props) {
  const { can, teams, roles, people, defaultRoleIds } = screen;
  const start = {
    name: person?.name ?? "",
    loginId: person?.loginId ?? "",
    teamId: person?.teamId ?? teams[0]!.id,
    active: person?.active ?? true,
    roleIds: person?.roleIds ?? defaultRoleIds,
  };
  const { draft, setDraft, dirty, named, ready } = useDraft(start);

  // 남의 로그인 정보를 바꿀 수 없는 사람이면 잠근다(서버가 같은 규칙으로 거절한다).
  const login = person ? person.canSetPassword : can.people;

  const form = useSave({
    input: { userId: person?.id, version: person?.version, ...draft },
    ready,
    preview: previewPerson,
    save: savePerson,
    lines: (preview) =>
      previewLines(preview, {
        people: nameMap(people),
        teams: nameMap(teams),
        target: draft.name.trim(),
      }),
    onSaved,
    onStale,
  });

  const toggleRole = (id: number) =>
    setDraft((d) => ({
      ...d,
      roleIds: d.roleIds.includes(id) ? d.roleIds.filter((r) => r !== id) : [...d.roleIds, id],
    }));

  return (
    <SavePanel
      title={person ? `${person.name}님` : "새 사람"}
      onClose={onClose}
      form={form}
      hint={saveHint(named ? null : "이름을 적으면 저장할 수 있어요", dirty)}
    >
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
            <span>아이디</span>
            <input
              className="control"
              value={draft.loginId}
              maxLength={32}
              disabled={!login}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(e) => setDraft({ ...draft, loginId: e.target.value })}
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

        {person?.canSetPassword && <PasswordBox userId={person.id} />}
    </SavePanel>
  );
}

/** 비밀번호는 「저장」과 따로 정한다. 바꾼 기록·되돌리기에 값이 남지 않는다. */
function PasswordBox({ userId }: { userId: number }) {
  const [password, setTyped] = useState("");
  const [note, setNote] = useState<{ text: string; tone?: "error" }>();
  const [saving, startSaving] = useTransition();

  const submit = () =>
    startSaving(async () => {
      const done = await setPassword({ userId, password });
      if (!done.ok) return setNote({ text: errorText(done.code, done.field), tone: "error" });
      setTyped("");
      setNote({ text: "비밀번호를 정했어요" });
    });

  // 바깥 저장 칸의 form 안이라 Enter 를 여기서 끝낸다.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Enter") return;
    event.preventDefault();
    event.stopPropagation();
    if (password) submit();
  };

  return (
    <div className="password">
      <label className="field">
        <span>새 비밀번호</span>
        <input
          className="control"
          type="password"
          value={password}
          autoComplete="new-password"
          onKeyDown={onKeyDown}
          onChange={(e) => setTyped(e.target.value)}
        />
      </label>
      <button type="button" className="btn" disabled={!password || saving} onClick={submit}>
        비밀번호 정하기
      </button>
      <div className="effects" aria-live="polite">
        {note && <p className={note.tone}>{note.text}</p>}
      </div>
    </div>
  );
}
