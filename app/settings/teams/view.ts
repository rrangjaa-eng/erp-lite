/** 「팀·팀장」 화면의 문구. */
import type { AdminPreview } from "../../../src/flow/admin";
import {
  blockers,
  cannotSubmit,
  emptiedTeams,
  expensesToReassign,
  plain,
  warn,
  type Line,
  type NameMap,
} from "../text";

type Context = { people: NameMap; teams: NameMap; /** 팀장을 새로 정하는가 */ newLead: boolean };

export function teamPreviewLines(preview: AdminPreview, context: Context): Line[] {
  const expenses = expensesToReassign(preview);
  const reassign = expenses > 0 ? `진행 중 ${expenses}건은 넘겨야 해요` : null;
  const lead = context.newLead
    ? [plain(["새로 내는 건부터 새 팀장이 결재해요", reassign].filter(Boolean).join(" · "))]
    : [];
  return [
    ...blockers(preview),
    ...lead,
    ...emptiedTeams(preview, context.teams),
    ...(!context.newLead && reassign ? [warn(reassign)] : []),
    ...cannotSubmit(preview, (id) => `${context.people.get(id)}님`),
  ];
}
