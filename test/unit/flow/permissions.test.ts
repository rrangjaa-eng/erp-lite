import { describe, expect, it } from "vitest";
import { buildRoute, can, type Actor, type Facts, type RouteInput } from "../../../src/flow/permissions";

const member: Actor = { id: 1, role: "member" };
const lead: Actor = { id: 2, role: "lead" };
const officer: Actor = { id: 3, role: "finance" };
const admin: Actor = { id: 4, role: "admin" };
const otherFinance: Actor = { id: 5, role: "finance" };

const route = (over: Partial<RouteInput>) =>
  buildRoute({
    route: ["lead", "finance"],
    authorId: member.id,
    leadId: lead.id,
    officerId: officer.id,
    adminIds: [admin.id],
    allowSelf: false,
    ...over,
  });

const leadStep = { role: "lead", approverId: lead.id };
const financeStep = { role: "finance", approverId: officer.id };
const adminStep = { role: "admin", approverId: null };

describe("결재 줄 만들기 (FOUNDATION 1-4)", () => {
  it("팀원 작성 → 팀장·경영관리 2단계, 지급은 경영관리 담당", () => {
    expect(route({})).toEqual({ steps: [leadStep, financeStep], payerId: officer.id });
  });
  it("팀장 작성 → 경영관리 1단계만", () => {
    expect(route({ authorId: lead.id })).toEqual({ steps: [financeStep], payerId: officer.id });
  });
  it("경영관리 담당 작성 → 팀장 승인, 지급은 관리자", () => {
    expect(route({ authorId: officer.id })).toEqual({ steps: [leadStep], payerId: null });
  });
  it("팀장이자 경영관리 담당이 작성 → 관리자가 승인·지급", () => {
    expect(route({ authorId: lead.id, officerId: lead.id })).toEqual({
      steps: [adminStep],
      payerId: null,
    });
  });
  it("작성자가 유일한 관리자이고 다른 사람이 없음 → NO_APPROVER", () => {
    expect(() =>
      route({ authorId: admin.id, leadId: admin.id, officerId: null, adminIds: [admin.id] }),
    ).toThrow("NO_APPROVER");
  });
  it("팀장 없는 팀 → NO_APPROVER", () => {
    expect(() => route({ leadId: null })).toThrow("NO_APPROVER");
  });
  it("경영관리 담당 작성, 관리자 없음 → NO_PAYER", () => {
    expect(() => route({ authorId: officer.id, adminIds: [] })).toThrow("NO_PAYER");
  });
  it("allow_self_approval 켬 → 건너뛰지 않고 본인이 지급", () => {
    expect(route({ authorId: officer.id, allowSelf: true })).toEqual({
      steps: [leadStep, financeStep],
      payerId: officer.id,
    });
  });
  it("경영관리 담당 미지정 → 경영관리 단계는 관리자", () => {
    expect(route({ officerId: null })).toEqual({ steps: [leadStep, adminStep], payerId: null });
  });
  it("팀장 작성 + 담당 미지정 → 관리자 단계는 하나뿐", () => {
    expect(route({ authorId: lead.id, officerId: null })).toEqual({
      steps: [adminStep],
      payerId: null,
    });
  });
});

const facts = (over: Partial<Facts>): Facts => ({
  authorId: member.id,
  round: 1,
  payerId: officer.id,
  current: { approverId: lead.id },
  approvedInRound: false,
  undoActorId: null,
  ...over,
});
const off = { allowSelf: false };
const on = { allowSelf: true };

describe("can()", () => {
  it.each(["edit", "delete", "submit", "withdraw", "attach", "detach"] as const)("%s 는 작성자만", (action) => {
    const f = facts({ round: 0 });
    expect(can(member, action, f, off)).toBeNull();
    for (const other of [lead, officer, admin]) expect(can(other, action, f, off)).toBe("FORBIDDEN");
  });

  it("한 번이라도 제출한 초안은 지우지 않는다(결재 기록 보존)", () => {
    expect(can(member, "delete", facts({ round: 1 }), off)).toBe("HAS_HISTORY");
  });

  it("이 회차에 승인이 있으면 회수할 수 없다", () => {
    expect(can(member, "withdraw", facts({ approvedInRound: true }), off)).toBe("ALREADY_APPROVED");
  });

  it.each(["approve", "reject"] as const)("%s 는 지금 차례의 박힌 사람만", (action) => {
    expect(can(lead, action, facts({}), off)).toBeNull();
    for (const other of [member, officer, admin, { id: 9, role: "lead" } as const]) {
      expect(can(other, action, facts({}), off)).toBe("FORBIDDEN");
    }
  });

  it("제출 뒤 팀장이 바뀌어도 박힌 사람만 승인한다", () => {
    const newLead: Actor = { id: 9, role: "lead" };
    const oldLead: Actor = { id: lead.id, role: "member" };
    expect(can(newLead, "approve", facts({}), off)).toBe("FORBIDDEN");
    expect(can(oldLead, "approve", facts({}), off)).toBeNull();
  });

  it("관리자 단계는 작성자가 아닌 관리자 누구나", () => {
    const f = facts({ current: { approverId: null } });
    expect(can(admin, "approve", f, off)).toBeNull();
    expect(can(officer, "approve", f, off)).toBe("FORBIDDEN");
    const own = { ...f, authorId: admin.id };
    expect(can(admin, "approve", own, off)).toBe("FORBIDDEN");
    expect(can(admin, "approve", own, on)).toBeNull();
  });

  it("박힌 결재자가 작성자여도 설정이 꺼져 있으면 승인 못 한다", () => {
    const f = facts({ authorId: lead.id });
    expect(can(lead, "approve", f, off)).toBe("FORBIDDEN");
    expect(can(lead, "approve", f, on)).toBeNull();
  });

  it("승인 취소는 그 승인을 한 사람만, 되돌릴 승인이 있을 때만", () => {
    expect(can(lead, "cancel_approval", facts({ undoActorId: lead.id }), off)).toBeNull();
    expect(can(officer, "cancel_approval", facts({ undoActorId: lead.id }), off)).toBe("FORBIDDEN");
    expect(can(lead, "cancel_approval", facts({}), off)).toBe("FORBIDDEN");
  });

  it("지급은 박힌 지급자만", () => {
    expect(can(officer, "pay", facts({}), off)).toBeNull();
    for (const other of [member, lead, admin, otherFinance]) {
      expect(can(other, "pay", facts({}), off)).toBe("FORBIDDEN");
    }
  });

  it("지급자가 비어 있으면 작성자가 아닌 관리자, 본인 지급은 설정을 켰을 때만", () => {
    expect(can(admin, "pay", facts({ payerId: null }), off)).toBeNull();
    expect(can(officer, "pay", facts({ payerId: null }), off)).toBe("FORBIDDEN");
    const own = facts({ payerId: null, authorId: admin.id });
    expect(can(admin, "pay", own, off)).toBe("FORBIDDEN");
    expect(can(admin, "pay", own, on)).toBeNull();
  });

  it.each([
    ["작성자", member, officer.id, null],
    ["박힌 지급자", officer, officer.id, null],
    ["관리자", admin, officer.id, null],
    ["지급자가 비었을 때 관리자", admin, null, null],
    ["결재만 하는 팀장", lead, officer.id, "FORBIDDEN"],
    ["열람만 하는 finance 역할", otherFinance, officer.id, "FORBIDDEN"],
    ["지급자가 비었을 때 finance 역할", officer, null, "FORBIDDEN"],
  ])("계좌 전체 보기: %s", (_name, actor, payerId, expected) => {
    expect(can(actor, "view_account", facts({ payerId }), off)).toBe(expected);
  });

  it("지급 취소는 지급자 또는 작성자가 아닌 관리자", () => {
    expect(can(officer, "cancel_payment", facts({}), off)).toBeNull();
    expect(can(admin, "cancel_payment", facts({}), off)).toBeNull();
    expect(can(lead, "cancel_payment", facts({}), off)).toBe("FORBIDDEN");
    expect(can(admin, "cancel_payment", facts({ authorId: admin.id }), off)).toBe("FORBIDDEN");
  });
});
