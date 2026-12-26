"use client";

import { useState, useTransition } from "react";
import type { TeamsScreen, Team } from "../../../src/flow/admin-queries";
import { deleteTeam, previewTeam, saveTeam } from "../actions";
import { SavePanel, saveHint, useDraft, useSave, type FormProps } from "../edit-panel";
import type { Saved } from "../list-screen";
import { errorText, nameMap } from "../text";
import { teamPreviewLines } from "./view";

type Props = FormProps & {
  screen: TeamsScreen;
  /** null 이면 새 팀. */
  team: Team | null;
  onDeleted: (saved: Saved) => void;
};

export function TeamForm({ screen, team, onSaved, onDeleted, onStale, onClose }: Props) {
  const { people, teams } = screen;
  const start = { name: team?.name ?? "", leadUserId: team?.leadUserId ?? null };
  const { draft, setDraft, dirty, named, ready } = useDraft(start);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, startDeleting] = useTransition();

  const form = useSave({
    input: { teamId: team?.id, version: team?.version, ...draft },
    ready,
    preview: previewTeam,
    save: saveTeam,
    lines: (preview) =>
      teamPreviewLines(preview, {
        people: nameMap(people),
        // 이름도 함께 바꾸는 중이면 새 이름으로 말한다.
        teams: team ? new Map([...nameMap(teams), [team.id, draft.name.trim()]]) : nameMap(teams),
        newLead: draft.leadUserId !== null && draft.leadUserId !== start.leadUserId,
      }),
    onSaved,
    onStale,
  });

  const remove = () =>
    startDeleting(async () => {
      const done = await deleteTeam({ teamId: team!.id, version: team!.version });
      if (done.ok) return onDeleted(done.data);
      setDeleteError(errorText(done.code, done.field));
      if (done.code === "CONFLICT") onStale();
    });

  // 팀장은 활성인 사람 중에서. 이미 정해진 비활성 팀장은 보여는 준다.
  const choices = people.filter((p) => p.active || p.id === start.leadUserId);

  return (
    <SavePanel
      title={team ? team.name : "새 팀"}
      onClose={onClose}
      form={form}
      hint={saveHint(named ? null : "팀 이름을 적으면 저장할 수 있어요", dirty)}
      error={deleteError}
    >
      <div className="fields">
        <label className="field">
          <span>팀 이름</span>
          <input
            className="control"
            value={draft.name}
            maxLength={50}
            autoComplete="off"
            onChange={(e) => setDraft({ ...draft, name: e.target.value })}
          />
        </label>
        <label className="field">
          <span>팀장</span>
          <select
            className="control"
            value={draft.leadUserId ?? ""}
            onChange={(e) =>
              setDraft({ ...draft, leadUserId: e.target.value ? Number(e.target.value) : null })
            }
          >
            <option value="">없음</option>
            {choices.map((p) => (
              <option key={p.id} value={p.id}>
                {p.active ? p.name : `${p.name} (비활성)`}
              </option>
            ))}
          </select>
        </label>
        {team && (
          <div className="side-act">
            <button
              type="button"
              className="btn"
              disabled={team.members > 0 || deleting}
              onClick={remove}
            >
              팀 지우기
            </button>
            {team.members > 0 && <span className="why">사람이 있는 팀은 지울 수 없어요.</span>}
          </div>
        )}
      </div>
    </SavePanel>
  );
}
