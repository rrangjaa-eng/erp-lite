/** 설정 화면들이 함께 쓰는 문구. 셈이나 판정은 하지 않는다. */
import type { AdminPreview } from "../../src/flow/admin";
import type { ErrorCode } from "../../src/flow/errors";

const LAST_KEY = "역할과 사람을 관리할 사람이 남지 않아요. 다른 사람에게 먼저 주세요.";

export type Line = { text: string; tone: "plain" | "warn" };

export const plain = (text: string): Line => ({ text, tone: "plain" });
export const warn = (text: string): Line => ({ text, tone: "warn" });

export type NameMap = ReadonlyMap<number, string>;

export const nameMap = (rows: readonly { id: number; name: string }[]): NameMap =>
  new Map(rows.map((r) => [r.id, r.name]));

/** 저장을 막거나 다르게 만드는 것. 미리보기 맨 위. */
export const blockers = (preview: AdminPreview): Line[] => [
  ...(preview.lastKeyLost ? [warn(LAST_KEY)] : []),
  ...(preview.needsApproval ? [warn("다른 관리자의 승인이 필요해요")] : []),
];

export const emptiedTeams = (preview: AdminPreview, teams: NameMap): Line[] =>
  preview.teamLeadEmptied.map(({ teamId }) =>
    warn(`${teams.get(teamId)!.replace(/팀$/, "")}팀 팀장이 비게 돼요`),
  );

export const cannotSubmit = (preview: AdminPreview, person: (id: number) => string): Line[] => {
  const ids = [...new Set(preview.cannotSubmit.map((b) => b.userId))];
  return ids.length > 0 ? [warn(`${ids.map(person).join(", ")}이 지출을 낼 수 없어요`)] : [];
};

/** 넘겨야 할 지출결의 수. 한 건의 여러 단계는 하나다. */
export const expensesToReassign = (preview: AdminPreview) =>
  new Set(preview.stepsToReassign.map((s) => s.expenseId)).size;

export function errorText(code: ErrorCode, field?: string): string {
  if (code === "CONFLICT") return "다른 사람이 먼저 바꿨어요. 새로 불러올게요.";
  if (code === "LAST_KEY") return LAST_KEY;
  if (code === "FORBIDDEN") return "바꿀 권한이 없어요.";
  if (code === "UNAUTHENTICATED") return "다시 로그인해 주세요.";
  if (code === "STEP_NOT_QUALIFIED") return "그 사람은 이 단계를 맡을 수 없어요.";
  // admin-apply 가 고치는 방법까지 적은 문장은 그대로, 칸 이름만 온 것은 일반 문구.
  if (code === "INVALID_INPUT" && field && /[가-힣]/.test(field)) return field;
  return "입력한 내용을 다시 확인해 주세요.";
}
