import { describe, expect, it } from "vitest";
import {
  accountDigits,
  choiceOf,
  CHOICES,
  explain,
  failText,
  formatAmount,
  readDraft,
  tooBig,
  parseAmount,
  parseCount,
  shortDate,
  statusText,
} from "../../app/expenses/view";
import { EVIDENCE_MAX_BYTES, MAX_RECIPIENTS, MAX_WON } from "../../src/limits";

describe("금액 칸", () => {
  it("쉼표를 붙여 보여 준다", () => {
    expect(formatAmount("500000")).toBe("500,000");
    expect(formatAmount("1,0000")).toBe("10,000");
    expect(formatAmount("0")).toBe("0");
    expect(formatAmount("007")).toBe("7");
    expect(formatAmount("")).toBe("");
    // 큰 수도 자릿수를 잃지 않는다.
    expect(formatAmount("99999999999999999999")).toBe("99,999,999,999,999,999,999");
  });

  it("틀린 글자는 지우지 않고 그대로 둔다(몰래 다른 금액이 되지 않게)", () => {
    expect(formatAmount("-5000")).toBe("-5000");
    expect(formatAmount("1500.5")).toBe("1500.5");
    expect(formatAmount("1e9")).toBe("1e9");
  });

  it.each([
    ["0", 0],
    ["1", 1],
    ["1,000,000", 1_000_000],
    [String(MAX_WON), MAX_WON],
  ])("%s 원을 읽는다", (text, value) => {
    expect(parseAmount(text)).toEqual({ ok: true, value });
  });

  it.each([
    ["", "금액을 적어 주세요."],
    ["-1", "0원 이상의 숫자만 적어 주세요."],
    ["1.5", "원 단위로만 적어 주세요."],
    ["1e9", "0원 이상의 숫자만 적어 주세요."],
    ["만원", "0원 이상의 숫자만 적어 주세요."],
    [String(MAX_WON + 1), "금액이 너무 커요."],
    ["99999999999999999999", "금액이 너무 커요."],
  ])("%j 는 거절", (text, message) => {
    expect(parseAmount(text)).toEqual({ ok: false, message });
  });
});

describe("인원 칸", () => {
  it.each(["1", "40", String(MAX_RECIPIENTS)])("%s 명", (text) => {
    expect(parseCount(text)).toEqual({ ok: true, value: Number(text) });
  });
  it.each(["", "0", "-1", "2.5", String(MAX_RECIPIENTS + 1), "99999999999999999999"])(
    "%j 는 거절",
    (text) => {
      expect(parseCount(text).ok).toBe(false);
    },
  );
});

describe("계좌·날짜·상태", () => {
  it("계좌 번호의 줄표와 빈칸은 뗀다", () => {
    expect(accountDigits("110-123 4821")).toBe("1101234821");
    expect(accountDigits("110a")).toBe("110a");
  });
  it("날짜는 월-일", () => expect(shortDate("2026-12-05")).toBe("12-05"));
  it("상태 줄", () => {
    const step = { label: "팀장", name: "최민아", current: true };
    expect(statusText("submitted", [step])).toBe("팀장 최민아 확인 중");
    expect(statusText("approved", [])).toBe("승인 끝 · 입금 기다리는 중");
    expect(statusText("draft", [])).toBe("아직 안 냈어요");
  });
});

describe("누구에게 주나요", () => {
  it("네 가지 답은 세금 방식 하나씩", () => {
    expect(CHOICES.map((c) => c.method)).toEqual([
      "vat_added",
      "withholding",
      "company_borne",
      "none",
    ]);
    expect(choiceOf("withholding").title).toBe("개인이 한 일의 대가");
  });
});

describe("풀어 쓴 설명은 서버가 준 금액만 쓴다", () => {
  const tax = { vat: 0, withholding: 0, companyBorne: 0, payable: 500_000 };
  const text = (parts: ReturnType<typeof explain>) => parts.map((p) => p.text).join("");

  it.each([
    [
      "withholding",
      { ...tax, withholding: 16_500, payable: 483_500 },
      "약속한 500,000원에서 세금 16,500원을 떼고, 박서준 님께 483,500원을 보내요. 뗀 세금은 회사가 대신 신고하고 내요.",
    ],
    ["withholding", tax, "뗄 세금이 없어 박서준 님께 500,000원을 그대로 보내요."],
    [
      "vat_added",
      { ...tax, vat: 50_000, payable: 550_000 },
      "공급가 500,000원에 부가세 50,000원을 더해, 박서준 님께 550,000원을 보내요.",
    ],
    [
      "company_borne",
      { ...tax, companyBorne: 141_000 },
      "박서준 님께 500,000원을 보내요. 세금 141,000원은 회사가 따로 내요.",
    ],
    ["company_borne", tax, "박서준 님께 500,000원을 보내요. 면제라 회사가 낼 세금도 없어요."],
    ["none", tax, "박서준 님께 500,000원을 보내요. 뗄 세금이 없어요."],
  ] as const)("%s %#", (method, amounts, sentence) => {
    expect(text(explain(method, 500_000, "박서준", amounts))).toBe(sentence);
  });

  it("받는 분을 아직 안 적었으면 「받는 분」", () => {
    expect(text(explain("none", 1, " ", { ...tax, payable: 1 }))).toContain("받는 분 님께 1원");
  });
});

describe("쓰기 칸 읽기", () => {
  const filled = {
    title: " 강사료 ",
    method: "withholding" as const,
    taxKindId: 3,
    categoryId: 1,
    payeeName: "박서준",
    holder: "",
    bank: "신한",
    accountNo: "110-123-4821",
    amount: "500,000",
    count: "",
    evidenceDate: "2026-12-24",
  };

  it("서버 입력으로 바꾸고, 예금주는 비우면 받는 분, 인원은 여럿에게 줄 때만", () => {
    expect(readDraft(filled)).toEqual({
      ok: true,
      value: {
        title: "강사료",
        payeeName: "박서준",
        payeeBank: "신한",
        payeeAccountNo: "1101234821",
        payeeAccountHolder: "박서준",
        supplyKrw: 500_000,
        taxKindId: 3,
        categoryId: 1,
        recipientCount: 1,
        evidenceDate: "2026-12-24",
      },
    });
  });

  it("빈 칸과 틀린 칸은 칸마다 짧은 말", () => {
    const read = readDraft({
      ...filled,
      title: " ",
      method: "company_borne",
      count: "0",
      accountNo: "12345",
      amount: "-1",
      evidenceDate: "",
    });
    expect(read.ok).toBe(false);
    expect(!read.ok && Object.keys(read.errors).sort()).toEqual(
      ["accountNo", "amount", "count", "evidenceDate", "title"],
    );
  });

  it("파일 크기와 서버 오류 문구", () => {
    expect([0, 1, EVIDENCE_MAX_BYTES, EVIDENCE_MAX_BYTES + 1].map((size) => tooBig({ size }))).toEqual(
      [true, false, false, true],
    );
    expect(failText({ code: "NO_APPROVER" })).toContain("결재할 사람이 없어");
    expect(failText({ code: "INVALID_INPUT", field: "supplyKrw" })).toBe("금액이 너무 커요.");
    expect(failText({ code: "SETTING_INVALID", field: "EVIDENCE_STORE" })).toContain("파일 보관소");
    expect(failText({ code: "SETTING_INVALID", field: "tax_kinds" })).toContain("세금 설정");
    expect(failText({ code: "HAS_HISTORY" })).toContain("저장하지 못했어요");
  });
});
