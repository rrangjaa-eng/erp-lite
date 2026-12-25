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
  "draft set_vat_deductibility": "draft",
  "rejected set_vat_deductibility": "rejected",
  "submitted withdraw": "draft",
  "submitted approve": "submitted",
  "submitted reject": "rejected",
  "submitted cancel_approval": "submitted",
  "approved cancel_approval": "submitted",
  "approved pay": "paid",
  "approved send_back": "rejected",
  "submitted reassign": "submitted",
  "approved reassign": "approved",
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
  { id: 11, seq: 1, isPay: false, approvedBy: null },
  { id: 12, seq: 2, isPay: false, approvedBy: null },
  { id: 13, seq: 3, isPay: true, approvedBy: null },
];
/** 앞에서부터 n 단계가 승인된 결재 줄. */
const approvedSteps = (n: number) => steps.map((s, i) => (i < n ? { ...s, approvedBy: 9 } : s));
const approved = (stepId: number) => ({ stepId, kind: "approved" }) as const;

describe("결재 진행 상황", () => {
  it("승인 전에는 첫 단계가 차례이고 되돌릴 것이 없다", () => {
    expect(approvalState({ status: "submitted", currentSeq: 1 }, steps, [])).toEqual({
      current: steps[0],
      payStep: null,
      anyApprovalRecord: false,
      undo: null,
    });
  });

  it("다음 차례가 손대기 전까지 직전 승인만 되돌릴 수 있다", () => {
    const line = approvedSteps(1);
    const s = approvalState({ status: "submitted", currentSeq: 2 }, line, [approved(11)]);
    expect(s.anyApprovalRecord).toBe(true);
    expect(s.undo).toEqual(line[0]);
  });

  it.each([
    ["approved", 3],
    ["paid", null],
  ] as const)("%s 면 지급 단계가 잡히고 마지막 승인만 되돌린다", (status, currentSeq) => {
    const line = approvedSteps(2);
    const s = approvalState({ status, currentSeq }, line, []);
    expect(s.current).toEqual(currentSeq ? line[2] : null);
    expect(s.payStep).toEqual(line[2]);
    expect(s.undo).toEqual(status === "approved" ? line[1] : null);
  });

  it.each(["draft", "submitted", "rejected"] as const)("%s 면 지급 단계는 없다", (status) => {
    const s = approvalState({ status, currentSeq: null }, approvedSteps(2), []);
    expect(s.payStep).toBeNull();
    expect(s.undo).toBeNull();
  });

  it("승인이 취소돼도 이 회차에 승인 기록이 있었다는 것은 남는다", () => {
    const s = approvalState({ status: "submitted", currentSeq: 1 }, steps, [
      approved(11),
      { stepId: 11, kind: "cancelled" },
    ]);
    expect(s.anyApprovalRecord).toBe(true);
    expect(s.undo).toBeNull();
  });
});
