import { describe, expect, it } from "vitest";
import {
  blockedRows,
  changeText,
  dayText,
  names,
  switchLines,
  switchRecord,
} from "../../app/settings/blocked/view";
import type { BlockedScreen } from "../../src/flow/blocked-screen";

const screen: BlockedScreen = {
  me: 1,
  open: { people: true, teams: true, blocked: true },
  can: { rules: true },
  people: [
    { id: 1, name: "대표", teamId: 1 },
    { id: 2, name: "가람", teamId: 2 },
    { id: 3, name: "나래", teamId: 2 },
    { id: 4, name: "다온", teamId: 2 },
  ],
  teams: [
    { id: 1, name: "경영" },
    { id: 2, name: "영업" },
  ],
  roles: [{ id: 5, name: "직원" }],
  routes: [{ id: 1, name: "기본" }],
  a: [],
  b: [],
  c: [],
  d: [],
  e: [],
  f: {
    switch: { enabled: false, by: null, at: null, version: 0 },
    selfRoutes: [],
    recentSelf: [],
    alone: [],
  },
};
const rows = (over: Partial<BlockedScreen>) => blockedRows({ ...screen, ...over });
const lead = (userId: number) => ({
  userId,
  routeId: 1,
  reason: "TEAM_LEAD_MISSING" as const,
  seq: 1,
});

describe("막힌 곳 줄", () => {
  it("아무것도 없으면 빈 목록", () => {
    expect(rows({})).toEqual([]);
  });

  it("같은 팀·같은 이유로 못 내는 사람은 한 줄로, 팀장 화면으로 보낸다", () => {
    expect(rows({ a: [lead(2), lead(3), lead(4)] })).toMatchObject([
      {
        tag: "낼 수 없음",
        who: "가람님, 나래님 외 1명",
        text: "'기본' 1단계: 영업 팀에 팀장이 없어요",
        blocking: true,
        fix: { href: "/settings/teams?id=2", label: "팀장 정하기" },
      },
    ]);
  });

  it("지급할 사람이 없으면 사람 화면으로, 열 수 없으면 링크가 없다", () => {
    const a = [{ userId: 2, routeId: 1, reason: "NO_PAYER" as const, seq: 2 }];
    expect(rows({ a })[0]).toMatchObject({
      text: "'기본': 지급할 사람이 없어요",
      fix: { href: "/settings/people", label: "사람 화면에서 고치기" },
    });
    const closed = { people: false, teams: false, blocked: true };
    expect(rows({ a, open: closed })[0]!.fix).toBeNull();
  });

  it("자격을 잃은 담당자. 제목을 못 보는 사람에게는 번호만", () => {
    const step = {
      expenseId: 7,
      seq: 1,
      actorId: 2,
      reason: "NOT_QUALIFIED" as const,
      receivers: [1],
      docNo: "EX-26-0007",
      title: null,
      authorId: 3,
      version: 2,
      current: true,
      canReassign: true,
    };
    expect(rows({ b: [step] })[0]).toMatchObject({
      tag: "넘겨야 함",
      who: "가람님",
      text: "EX-26-0007 1단계 담당이 자격을 잃었어요",
    });
    expect(rows({ b: [{ ...step, title: "강의료", reason: "INACTIVE" }] })[0]!.text).toBe(
      "EX-26-0007 강의료 · 1단계 담당이 비활성이에요",
    );
  });

  it("막는 것이 먼저, 알려 주기만 하는 것은 뒤", () => {
    const found = rows({
      a: [lead(2)],
      e: [
        {
          requestId: 3,
          requestedBy: 2,
          createdAt: "2026-12-24T15:00:00.000Z",
          change: { kind: "team", op: "update", id: 2, version: 1, leadUserId: 2 },
          reason: null,
        },
      ],
      c: [{ cap: "pay", onlyHolder: 1, wouldBlock: [2, 3] }],
      f: {
        ...screen.f,
        selfRoutes: [
          { userId: 1, routeId: 1, approve: true, pay: false },
          { userId: 1, routeId: 2, approve: false, pay: true },
        ],
        alone: [{ eventId: 9, at: "2026-12-24T15:00:00.000Z", kind: "company", actorId: 1 }],
      },
    });
    expect(found.map((r) => [r.tag, r.blocking])).toEqual([
      ["낼 수 없음", true],
      ["승인 요청", true],
      ["한 명뿐", false],
      ["본인 처리", false],
      ["혼자 바꿈", false],
    ]);
    expect(found[1]!.text).toBe("영업 팀장 → 가람님");
    expect(found[2]!.text).toBe("지급할 사람이 한 명이에요. 빠지면 가람님, 나래님이 낼 수 없어요");
    expect(found[3]!.text).toBe("맡을 다른 사람이 없어 본인이 승인·지급해요");
    expect(found[4]!.text).toBe("12월 25일에 회사 규칙을 혼자 바꿨어요");
    expect(new Set(found.map((r) => r.key)).size).toBe(found.length);
  });
});

describe("요청 내용", () => {
  const change = (value: Parameters<typeof changeText>[0]) => changeText(value, screen);

  it("무엇이 어떻게 바뀌는지 이름으로", () => {
    expect(change({ kind: "grant", userId: 2, version: 1, roleIds: [5] })).toBe(
      "가람님 역할 → 직원",
    );
    expect(
      change({ kind: "user", op: "update", id: 2, version: 1, teamId: 1, active: false }),
    ).toBe("가람님: 팀 → 경영, 비활성");
    expect(change({ kind: "user", op: "create", name: "라온", teamId: 1, roleIds: [5] })).toBe(
      "새 사람 라온 (경영, 직원)",
    );
    expect(change({ kind: "team", op: "update", id: 2, version: 1, leadUserId: null })).toBe(
      "영업 팀장 → 없음",
    );
    expect(change({ kind: "team", op: "create", name: "기획", leadUserId: 1 })).toBe(
      "새 팀 기획 (팀장 대표님)",
    );
    expect(change({ kind: "team", op: "delete", id: 2, version: 1 })).toBe("영업 팀 지우기");
    expect(
      change({ kind: "company", key: "self_handling", version: 0, value: { enabled: true } }),
    ).toBe("본인 처리 켜기");
  });
});

describe("본인 처리 스위치 문구", () => {
  const preview = {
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
  const people = new Map([[1, "대표"]]);
  const texts = (enabled: boolean, over: object) =>
    switchLines(enabled, { ...preview, ...over }, people).map((l) => l.text);

  it("켜기 전에 누가 본인 처리로 가는지", () => {
    expect(texts(true, { selfHandled: [{ userId: 1, approve: true, pay: true }] })).toEqual([
      "켜면 본인 처리로 가는 사람: 대표님(승인·지급)",
    ]);
    expect(texts(true, {})).toEqual(["켜도 지금은 본인 처리로 가는 사람이 없어요"]);
  });

  it("끄기 전에 넘겨야 할 건", () => {
    const stepsToReassign = [
      { expenseId: 1, seq: 1 },
      { expenseId: 1, seq: 2 },
      { expenseId: 2, seq: 1 },
    ];
    expect(texts(false, { stepsToReassign })).toEqual([
      "본인 처리 중인 2건은 다른 사람에게 넘겨야 해요",
    ]);
    expect(texts(false, {})).toEqual([]);
  });

  it("누가 언제 켰는지. 날짜는 한국 시각", () => {
    expect(dayText("2026-12-24T15:00:00.000Z")).toBe("12월 25일");
    const at = "2026-12-24T15:00:00.000Z";
    expect(switchRecord({ enabled: true, by: 1, at, version: 1 }, people)).toBe(
      "대표님이 12월 25일에 켰어요",
    );
    expect(switchRecord({ enabled: false, by: 1, at, version: 2 }, people)).toBe(
      "대표님이 12월 25일에 껐어요",
    );
    expect(switchRecord({ enabled: false, by: null, at: null, version: 0 }, people)).toBeNull();
  });

  it("이름이 많으면 둘까지만", () => {
    expect(names([1], people)).toBe("대표님");
  });
});
