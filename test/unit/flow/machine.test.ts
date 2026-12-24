import { describe, expect, it } from "vitest";
import { EXPENSE_STATUSES } from "../../../db/schema";
import { ACTIONS, approvalState, lookup, TRANSITIONS } from "../../../src/flow/machine";

// 허용 전환 전부. 여기에 없는 (상태, 행동) 쌍은 모두 거부여야 한다.
const ALLOWED: Record<string, string | null> = {
  "draft edit": "draft",
  "draft delete": null,
  "draft submit": "submitted",
  "draft attach": "draft",
  "draft detach": "draft",
  "rejected attach": "rejected",
  "rejected detach": "rejected",
  "submitted withdraw": "draft",
  "submitted approve": "submitted",
  "submitted reject": "rejected",
  "submitted cancel_approval": "submitted",
  "approved cancel_approval": "submitted",
  "approved pay": "paid",
  "rejected edit": "rejected",
  "rejected submit": "submitted",
  "paid cancel_payment": "approved",
};

const pairs = EXPENSE_STATUSES.flatMap((status) => ACTIONS.map((action) => ({ status, action })));

describe("전환 표", () => {
  it.each(pairs)("$status + $action", ({ status, action }) => {
    const key = `${status} ${action}`;
    if (key in ALLOWED) expect(lookup(status, action).next).toBe(ALLOWED[key]);
    else expect(() => lookup(status, action)).toThrow("INVALID_STATE");
  });

  it("마지막 단계 승인만 approved 가 된다", () => {
    expect(lookup("submitted", "approve").whenLast).toBe("approved");
  });

  it("되돌리기 행동은 다음 상태에서 허용되는 행동이다", () => {
    for (const status of EXPENSE_STATUSES) {
      for (const row of Object.values(TRANSITIONS[status])) {
        if (!row.undo) continue;
        const next = row.next;
        expect(next && TRANSITIONS[next][row.undo]).toBeTruthy();
      }
    }
  });
});

const steps = [
  { id: 11, seq: 1, approverId: 2 },
  { id: 12, seq: 2, approverId: 3 },
];
const approved = (id: number, stepId: number, actorId: number) =>
  ({ id, stepId, actorId, kind: "approved" }) as const;

describe("결재 진행 상황", () => {
  it("승인 전에는 첫 단계가 차례이고 되돌릴 것이 없다", () => {
    expect(approvalState({ status: "submitted", currentSeq: 1 }, steps, [])).toEqual({
      current: steps[0],
      lastSeq: 2,
      approvedInRound: false,
      undo: null,
    });
  });

  it("다음 차례가 손대기 전까지 직전 승인만 되돌릴 수 있다", () => {
    const s = approvalState({ status: "submitted", currentSeq: 2 }, steps, [approved(1, 11, 2)]);
    expect(s.approvedInRound).toBe(true);
    expect(s.undo).toEqual({ seq: 1, actorId: 2 });
  });

  it("마지막 승인 뒤에는 마지막 승인만 되돌릴 수 있다", () => {
    const s = approvalState({ status: "approved", currentSeq: null }, steps, [
      approved(1, 11, 2),
      approved(2, 12, 3),
    ]);
    expect(s.undo).toEqual({ seq: 2, actorId: 3 });
  });

  it("승인이 취소돼도 이 회차에 승인 기록이 있었다는 것은 남는다", () => {
    const s = approvalState({ status: "submitted", currentSeq: 1 }, steps, [
      approved(1, 11, 2),
      { id: 2, stepId: 11, actorId: 2, kind: "cancelled" },
    ]);
    expect(s.approvedInRound).toBe(true);
    expect(s.undo).toBeNull();
  });
});
