/** 「사람」 화면의 문구. 셈이나 판정은 하지 않는다. */
import type { AdminPreview } from "../../../src/flow/admin";
import type { Capability } from "../../../src/flow/capabilities";
import type { ErrorCode } from "../../../src/flow/errors";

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

const LAST_KEY = "역할과 사람을 관리할 사람이 남지 않아요. 다른 사람에게 먼저 주세요.";

export type Names = {
  people: ReadonlyMap<number, string>;
  teams: ReadonlyMap<number, string>;
  /** 지금 적고 있는 사람. 새 사람은 아직 목록에 없다. */
  target: string;
};

export type Line = { text: string; tone: "plain" | "warn" };

const plain = (text: string): Line => ({ text, tone: "plain" });
const warn = (text: string): Line => ({ text, tone: "warn" });

export function previewLines(preview: AdminPreview, names: Names): Line[] {
  const person = (id: number) => `${names.people.get(id) ?? names.target}님`;
  const changes = (list: AdminPreview["gains"], verb: string) =>
    list.map(({ userId, caps }) =>
      plain(`${person(userId)}이 ${verb}: ${caps.map((c) => CAPABILITY_LABELS[c]).join(", ")}`),
    );
  const expenses = new Set(preview.stepsToReassign.map((s) => s.expenseId)).size;
  const blocked = [...new Set(preview.cannotSubmit.map((b) => b.userId))];

  return [
    ...(preview.lastKeyLost ? [warn(LAST_KEY)] : []),
    ...(preview.needsApproval ? [warn("다른 관리자의 승인이 필요해요")] : []),
    ...changes(preview.gains, "얻어요"),
    ...changes(preview.losses, "잃어요"),
    ...(expenses > 0 ? [warn(`이 사람이 담당인 진행 중 ${expenses}건을 넘겨야 해요`)] : []),
    ...preview.teamLeadEmptied.map(({ teamId }) =>
      warn(`${names.teams.get(teamId)!.replace(/팀$/, "")}팀 팀장이 비게 돼요`),
    ),
    ...(blocked.length > 0
      ? [warn(`${blocked.map(person).join(", ")}이 지출을 낼 수 없어요`)]
      : []),
  ];
}

/** 폰 카드 둘째 줄. 팀이 비면 역할만. */
export function teamAndRoles(teamName: string, roleNames: readonly string[]): string {
  return [teamName, roleNames.join(", ")].filter(Boolean).join(" · ");
}

export function errorText(code: ErrorCode, field?: string): string {
  if (code === "CONFLICT") return "다른 사람이 먼저 바꿨어요. 새로 불러올게요.";
  if (code === "LAST_KEY") return LAST_KEY;
  if (code === "FORBIDDEN") return "바꿀 권한이 없어요.";
  if (code === "UNAUTHENTICATED") return "다시 로그인해 주세요.";
  // admin-apply 가 고치는 방법까지 적은 문장은 그대로, 칸 이름만 온 것은 일반 문구.
  if (code === "INVALID_INPUT" && field && /[가-힣]/.test(field)) return field;
  return "입력한 내용을 다시 확인해 주세요.";
}
