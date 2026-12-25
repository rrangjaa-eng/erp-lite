import { describe, expect, it } from "vitest";
import { CAPABILITY_KEYS, SETTINGS_CAPS, canViewAdmin, type Capability } from "../../../src/flow/capabilities";
import { can, type Actor, type Facts } from "../../../src/flow/permissions";

const who = (id: number, ...caps: Capability[]): Actor => ({ id, caps: new Set(caps) });
const author = who(1, "expense.create");
const lead = who(2, "expense.create");
const payer = who(3, "expense.create", "pay");
const manager = who(4, "expense.manage");
const viewer = who(5, "expense.view_account");

const facts = (over: Partial<Facts> = {}): Facts => ({
  authorId: author.id,
  round: 1,
  current: { stepId: 1, actorId: lead.id, qualified: true },
  payStep: null,
  approvedInRound: false,
  undoActorId: null,
  payRowInRound: false,
  paidBy: null,
  ...over,
});
/** 승인이 끝나 지급 차례. */
const paying = (over: Partial<Facts> = {}) =>
  facts({ current: null, payStep: { actorId: payer.id, qualified: true }, ...over });

describe("can()", () => {
  it.each(["edit", "delete", "submit", "withdraw", "attach", "detach"] as const)(
    "%s 는 작성자만",
    (action) => {
      const f = facts({ round: 0 });
      expect(can(author, action, f)).toBeNull();
      for (const other of [lead, payer, manager]) expect(can(other, action, f)).toBe("FORBIDDEN");
    },
  );

  it("submit 은 지금 expense.create 가 있어야 한다", () => {
    expect(can(who(author.id), "submit", facts({ round: 0 }))).toBe("FORBIDDEN");
  });

  it("한 번이라도 낸 초안은 지우지 않고, 승인이 있으면 회수할 수 없다", () => {
    expect(can(author, "delete", facts())).toBe("HAS_HISTORY");
    expect(can(author, "withdraw", facts({ approvedInRound: true }))).toBe("ALREADY_APPROVED");
  });

  it.each([
    ["approve", [author, payer, manager]],
    ["reject", [author, payer]],
  ] as const)("%s 는 지금 차례의 자격 있는 담당자만", (action, others) => {
    expect(can(lead, action, facts())).toBeNull();
    for (const other of others) {
      expect(can(other, action, facts())).toBe("FORBIDDEN");
    }
    const lost = facts({ current: { stepId: 1, actorId: lead.id, qualified: false } });
    expect(can(lead, action, lost)).toBe("STEP_NOT_QUALIFIED");
    expect(can(lead, action, facts({ current: null }))).toBe("FORBIDDEN");
  });

  it("pay 는 이번 회차 지급 단계의 자격 있는 담당자만", () => {
    expect(can(payer, "pay", paying())).toBeNull();
    for (const other of [author, lead, manager]) {
      expect(can(other, "pay", paying())).toBe("FORBIDDEN");
    }
    const lost = paying({ payStep: { actorId: payer.id, qualified: false } });
    expect(can(payer, "pay", lost)).toBe("STEP_NOT_QUALIFIED");
  });

  it("승인 취소는 그 승인을 한 사람만", () => {
    expect(can(lead, "cancel_approval", facts({ undoActorId: lead.id }))).toBeNull();
    expect(can(payer, "cancel_approval", facts({ undoActorId: lead.id }))).toBe("FORBIDDEN");
    expect(can(lead, "cancel_approval", facts())).toBe("FORBIDDEN");
  });

  it.each([
    ["reject", facts()],
    ["send_back", paying()],
  ] as const)("%s 는 작성자 아닌 expense.manage 도 할 수 있다", (action, f) => {
    expect(can(manager, action, f)).toBeNull();
    expect(can(manager, action, { ...f, authorId: manager.id })).toBe("FORBIDDEN");
  });

  it("send_back 은 지급 단계의 자격 있는 담당자(manage 없이)", () => {
    expect(can(payer, "send_back", paying())).toBeNull();
    for (const other of [author, lead]) expect(can(other, "send_back", paying())).toBe("FORBIDDEN");
    const lost = paying({ payStep: { actorId: payer.id, qualified: false } });
    expect(can(payer, "send_back", lost)).toBe("STEP_NOT_QUALIFIED");
  });

  it("reassign 은 지금 차례가 있을 때 작성자 아닌 expense.manage 만", () => {
    expect(can(manager, "reassign", facts())).toBeNull();
    for (const other of [author, lead, payer]) {
      expect(can(other, "reassign", facts())).toBe("FORBIDDEN");
    }
    expect(can(manager, "reassign", facts({ authorId: manager.id }))).toBe("FORBIDDEN");
    expect(can(manager, "reassign", facts({ current: null }))).toBe("FORBIDDEN");
  });

  it("이번 회차에 지급 줄이 있으면 승인 취소를 못 한다", () => {
    const f = paying({ undoActorId: lead.id, payRowInRound: true });
    expect(can(lead, "cancel_approval", f)).toBe("FORBIDDEN");
  });

  it("지급 취소는 지급한 사람(지금 pay) 또는 작성자 아닌 manage", () => {
    const paid = paying({ paidBy: payer.id });
    expect(can(payer, "cancel_payment", paid)).toBeNull();
    expect(can(manager, "cancel_payment", paid)).toBeNull();
    expect(can(who(payer.id), "cancel_payment", paid)).toBe("FORBIDDEN");
    expect(can(lead, "cancel_payment", paid)).toBe("FORBIDDEN");
    const own = paying({ paidBy: payer.id, authorId: manager.id });
    expect(can(manager, "cancel_payment", own)).toBe("FORBIDDEN");
  });

  it.each([
    ["작성자", author, facts(), null],
    ["view_account", viewer, facts(), null],
    ["지급 단계 담당자(지금 pay)", payer, paying(), null],
    ["지급 단계 담당자가 pay 를 잃음", who(payer.id), paying(), "FORBIDDEN"],
    ["지급 차례가 아닌 회차(반려·진행)", payer, facts(), "FORBIDDEN"],
    ["결재만 하는 팀장", lead, paying(), "FORBIDDEN"],
    ["expense.manage 만", manager, paying(), "FORBIDDEN"],
  ] as const)("계좌 전체 보기: %s", (_name, actor, f, expected) => {
    expect(can(actor, "view_account", f)).toBe(expected);
  });

  it("모든 능력이 사례표에 나온다", () => {
    const used = new Set([author, lead, payer, manager, viewer].flatMap((a) => [...a.caps]));
    for (const cap of SETTINGS_CAPS) expect(canViewAdmin(new Set([cap]))).toBe(true);
    // view_all 은 can() 이 아니라 보는 범위(visibleTo)가, backup_approve 는 결재선·자격 SQL 이 읽는다(test/db).
    const elsewhere: Capability[] = ["expense.view_all", "expense.backup_approve", ...SETTINGS_CAPS];
    expect([...used, ...elsewhere].sort()).toEqual([...CAPABILITY_KEYS].sort());
  });
});
