import { describe, expect, it } from "vitest";
import { previewLines, teamAndRoles } from "../../app/settings/people/view";
import { errorText } from "../../app/settings/text";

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
const names = {
  people: new Map([
    [1, "가람"],
    [2, "나래"],
  ]),
  teams: new Map([
    [1, "디자인"],
    [2, "영업팀"],
  ]),
  target: "새사람",
};
const texts = (over: object) => previewLines({ ...empty, ...over }, names).map((l) => l.text);

describe("저장 전 미리보기 문구", () => {
  it("바뀌는 것이 없으면 한 줄도 없다", () => {
    expect(texts({})).toEqual([]);
  });

  it("누가 무엇을 얻고 잃는지 이름으로. 아직 없는 사람은 적고 있는 이름", () => {
    expect(
      texts({
        gains: [{ userId: 9, caps: ["pay", "expense.view_all"] }],
        losses: [{ userId: 2, caps: ["settings.roles"] }],
      }),
    ).toEqual(["새사람님이 얻어요: 지급, 모든 지출 보기", "나래님이 잃어요: 역할 관리"]);
  });

  it("넘겨야 할 건은 지출결의 수로 센다", () => {
    expect(
      texts({
        stepsToReassign: [
          { expenseId: 7, seq: 1 },
          { expenseId: 7, seq: 2 },
          { expenseId: 8, seq: 1 },
        ],
      }),
    ).toEqual(["이 사람이 담당인 진행 중 2건을 넘겨야 해요"]);
  });

  it("빈 팀장과 낼 수 없는 사람(사람마다 한 번)", () => {
    expect(
      texts({
        teamLeadEmptied: [
          { teamId: 1, members: 3 },
          { teamId: 2, members: 0 },
        ],
        cannotSubmit: [
          { userId: 1, routeId: 1 },
          { userId: 1, routeId: 2 },
          { userId: 2, routeId: 1 },
        ],
      }),
    ).toEqual([
      "디자인팀 팀장이 비게 돼요",
      "영업팀 팀장이 비게 돼요",
      "가람님, 나래님이 지출을 낼 수 없어요",
    ]);
  });

  it("막는 것과 승인이 필요한 것이 맨 위", () => {
    expect(texts({ lastKeyLost: true })[0]).toBe(
      "역할과 사람을 관리할 사람이 남지 않아요. 다른 사람에게 먼저 주세요.",
    );
    expect(texts({ needsApproval: true })[0]).toBe("다른 관리자의 승인이 필요해요");
  });
});

describe("오류 문구", () => {
  it("서버가 준 문장은 그대로, 코드와 칸 이름은 바꿔 말한다", () => {
    expect(errorText("INVALID_INPUT", "이름을 적어 주세요.")).toBe("이름을 적어 주세요.");
    expect(errorText("INVALID_INPUT", "roleIds")).toBe("입력한 내용을 다시 확인해 주세요.");
    expect(errorText("CONFLICT")).toBe("다른 사람이 먼저 바꿨어요. 새로 불러올게요.");
    expect(errorText("LAST_KEY")).toBe(
      "역할과 사람을 관리할 사람이 남지 않아요. 다른 사람에게 먼저 주세요.",
    );
    expect(errorText("FORBIDDEN")).toBe("바꿀 권한이 없어요.");
  });
});

describe("폰 카드 둘째 줄", () => {
  it("팀과 역할을 한 줄로 잇는다", () => {
    expect(teamAndRoles("경영", ["관리자"])).toBe("경영 · 관리자");
    expect(teamAndRoles("경영", ["경영관리", "직원"])).toBe("경영 · 경영관리, 직원");
  });

  it("팀이 비면 역할만, 역할이 없으면 팀만", () => {
    expect(teamAndRoles("", ["직원"])).toBe("직원");
    expect(teamAndRoles("경영", [])).toBe("경영");
  });
});
