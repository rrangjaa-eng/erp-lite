import { describe, expect, it } from "vitest";
import { teamPreviewLines } from "../../app/settings/teams/view";

const empty = {
  gains: [],
  losses: [],
  cannotSubmit: [],
  stepsToReassign: [],
  teamLeadEmptied: [],
  selfHandled: [],
  selfGrowth: false,
  needsApproval: false,
  lastKeyLost: false,
};
const context = {
  people: new Map([[1, "가람"]]),
  teams: new Map([[1, "영업팀"]]),
  newLead: false,
};
const texts = (over: object, more: object = {}) =>
  teamPreviewLines({ ...empty, ...over }, { ...context, ...more }).map((l) => l.text);
const steps = [
  { expenseId: 7, seq: 1 },
  { expenseId: 7, seq: 2 },
  { expenseId: 8, seq: 1 },
];

describe("팀 저장 전 미리보기 문구", () => {
  it("바뀌는 것이 없으면 한 줄도 없다", () => {
    expect(texts({})).toEqual([]);
  });

  it("새 팀장을 정하면 언제부터인지, 넘길 건은 지출결의 수로", () => {
    expect(texts({}, { newLead: true })).toEqual(["새로 내는 건부터 새 팀장이 결재해요"]);
    expect(texts({ stepsToReassign: steps }, { newLead: true })).toEqual([
      "새로 내는 건부터 새 팀장이 결재해요 · 진행 중 2건은 넘겨야 해요",
    ]);
  });

  it("팀장을 비우면 빈다는 것과 낼 수 없는 사람", () => {
    expect(
      texts({
        stepsToReassign: steps,
        teamLeadEmptied: [{ teamId: 1, members: 1 }],
        cannotSubmit: [{ userId: 1, routeId: 1 }],
      }),
    ).toEqual([
      "영업팀 팀장이 비게 돼요",
      "진행 중 2건은 넘겨야 해요",
      "가람님이 지출을 낼 수 없어요",
    ]);
  });

  it("승인이 필요하면 맨 위", () => {
    expect(texts({ needsApproval: true }, { newLead: true })[0]).toBe(
      "다른 관리자의 승인이 필요해요",
    );
  });
});
