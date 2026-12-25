"use client";

import type { PeopleScreen, Person } from "../../../src/flow/admin-queries";
import { previewPerson, savePerson } from "../actions";
import { SavePanel, saveHint, useDraft, useSave, type FormProps } from "../edit-panel";
import { nameMap } from "../text";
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
    teamId: person?.teamId ?? teams[0]!.id,
    active: person?.active ?? true,
    roleIds: person?.roleIds ?? defaultRoleIds,
  };
  const { draft, setDraft, dirty, named, ready } = useDraft(start);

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

    </SavePanel>
  );
}
