/** 「사람」 화면의 문구. 셈이나 판정은 하지 않는다. */
import type { AdminPreview } from "../../../src/flow/admin";
import type { Capability } from "../../../src/flow/capabilities";
import {
  blockers,
  cannotSubmit,
  emptiedTeams,
  expensesToReassign,
  plain,
  warn,
  type Line,
} from "../text";

const CAPABILITY_LABELS: Record<Capability, string> = {
  "expense.create": "지출결의 쓰기",
  "expense.view_all": "모든 지출 보기",
  "expense.view_account": "계좌 번호 보기",
  "expense.manage": "지출 관리",
  "expense.backup_approve": "대신 승인",
  pay: "지급",
  "settings.people": "사람·팀 관리",
  "settings.roles": "역할 관리",
  "settings.routes": "결재 순서 관리",
  "settings.tax": "세금 관리",
};

export type Names = {
  people: ReadonlyMap<number, string>;
  teams: ReadonlyMap<number, string>;
  /** 지금 적고 있는 사람. 새 사람은 아직 목록에 없다. */
  target: string;
};

export function previewLines(preview: AdminPreview, names: Names): Line[] {
  const person = (id: number) => `${names.people.get(id) ?? names.target}님`;
  const changes = (list: AdminPreview["gains"], verb: string) =>
    list.map(({ userId, caps }) =>
      plain(`${person(userId)}이 ${verb}: ${caps.map((c) => CAPABILITY_LABELS[c]).join(", ")}`),
    );
  const expenses = expensesToReassign(preview);

  return [
    ...blockers(preview),
    ...changes(preview.gains, "얻어요"),
    ...changes(preview.losses, "잃어요"),
    ...(expenses > 0 ? [warn(`이 사람이 담당인 진행 중 ${expenses}건을 넘겨야 해요`)] : []),
    ...emptiedTeams(preview, names.teams),
    ...cannotSubmit(preview, person),
  ];
}

/** 폰 카드 둘째 줄. 팀이 비면 역할만. */
export function teamAndRoles(teamName: string, roleNames: readonly string[]): string {
  return [teamName, roleNames.join(", ")].filter(Boolean).join(" · ");
}
