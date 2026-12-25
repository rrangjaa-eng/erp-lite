/** 지출 화면의 문구와 칸 읽기. 세금은 셈하지 않고 서버가 준 금액을 글로 옮긴다. */
import type { TaxRule } from "../../src/money/tax";
import { wonText } from "../../src/money/formula";
import {
  ACCOUNT_NO_PATTERN,
  EVIDENCE_MAX_BYTES,
  MAX_RECIPIENTS,
  MAX_WON,
} from "../../src/limits";

export const CHOICES: readonly { method: TaxRule; title: string; hint: string }[] = [
  { method: "vat_added", title: "가게·회사", hint: "카드영수증·세금계산서가 있어요" },
  { method: "withholding", title: "개인이 한 일의 대가", hint: "강사, 외주, 촬영 등" },
  { method: "company_borne", title: "여러 사람에게 경품·사례", hint: "당첨자, 설문 참여자 등" },
  { method: "none", title: "세금 없는 지출", hint: "식대, 교육비 등" },
];

export const choiceOf = (method: TaxRule) => CHOICES.find((c) => c.method === method)!;

/** 금액 칸의 이름. 무엇을 적는지는 세금 방식마다 다르다. */
export const AMOUNT_LABELS: Record<TaxRule, string> = {
  vat_added: "공급가, 부가세 빼고",
  withholding: "약속한 금액",
  company_borne: "받는 분께 드릴 금액",
  none: "보낼 금액",
};

type Read = { ok: true; value: number } | { ok: false; message: string };
const no = (message: string): Read => ({ ok: false, message });

/** 숫자와 쉼표만 있을 때 쉼표를 다시 붙인다. 다른 글자가 있으면 그대로 두어 오류가 보이게 한다. */
export function formatAmount(text: string): string {
  if (!/^[\d,]*$/.test(text)) return text;
  const digits = text.replaceAll(",", "");
  return digits === "" ? "" : BigInt(digits).toLocaleString("en-US");
}

export function parseAmount(text: string): Read {
  const plain = text.replaceAll(",", "").trim();
  if (plain === "") return no("금액을 적어 주세요.");
  if (/^\d+\.\d*$/.test(plain)) return no("원 단위로만 적어 주세요.");
  if (!/^\d+$/.test(plain)) return no("0원 이상의 숫자만 적어 주세요.");
  if (BigInt(plain) > BigInt(MAX_WON)) return no("금액이 너무 커요.");
  return { ok: true, value: Number(plain) };
}

export function parseCount(text: string): Read {
  const value = /^\d+$/.test(text) ? Number(text) : 0;
  if (value >= 1 && value <= MAX_RECIPIENTS) return { ok: true, value };
  return no(`인원은 1명부터 ${MAX_RECIPIENTS.toLocaleString("en-US")}명까지 적어 주세요.`);
}

export const accountDigits = (text: string) => text.replace(/[\s-]/g, "");

export const shortDate = (date: string) => date.slice(5);

type Turn = { label: string; name: string; current: boolean; isPay?: boolean };

const STATUS_TEXT: Record<string, string> = {
  draft: "아직 안 냈어요",
  approved: "승인 끝 · 입금 기다리는 중",
  rejected: "돌려받음",
  paid: "입금 끝",
};

/** 결재 중이면 지금 차례인 사람, 그 밖에는 상태마다 정한 말. */
export function statusText(status: string, steps: readonly Turn[]): string {
  const now = steps.find((s) => s.current && !s.isPay);
  if (now) return `${now.label} ${now.name} 확인 중`;
  return STATUS_TEXT[status] ?? "확인 중";
}

type Amounts = { vat: number; withholding: number; companyBorne: number; payable: number };
export type Part = { text: string; strong?: boolean };

const t = (text: string): Part => ({ text });
const b = (amount: number): Part => ({ text: wonText(amount), strong: true });

/** 「약속한 …원에서 …」 한두 문장. */
export function explain(method: TaxRule, supply: number, payee: string, a: Amounts): Part[] {
  const to = `${payee.trim() || "받는 분"} 님께 `;
  const given = wonText(supply);
  switch (method) {
    case "vat_added":
      return [t(`공급가 ${given}에 부가세 `), b(a.vat), t(`을 더해, ${to}`), b(a.payable), t("을 보내요.")];
    case "withholding":
      if (a.withholding === 0) {
        return [t(`뗄 세금이 없어 ${to}`), b(a.payable), t("을 그대로 보내요.")];
      }
      return [
        t(`약속한 ${given}에서 세금 `),
        b(a.withholding),
        t(`을 떼고, ${to}`),
        b(a.payable),
        t("을 보내요. 뗀 세금은 회사가 대신 신고하고 내요."),
      ];
    case "company_borne":
      if (a.companyBorne === 0) {
        return [t(to), b(a.payable), t("을 보내요. 면제라 회사가 낼 세금도 없어요.")];
      }
      return [t(to), b(a.payable), t("을 보내요. 세금 "), b(a.companyBorne), t("은 회사가 따로 내요.")];
    case "none":
      return [t(to), b(a.payable), t("을 보내요. 뗄 세금이 없어요.")];
  }
}

/** 쓰기 칸에 적힌 그대로의 값. 보낼 때 readDraft 가 읽는다. */
export type Draft = {
  title: string;
  method: TaxRule | null;
  taxKindId: number | null;
  categoryId: number | null;
  payeeName: string;
  holder: string;
  bank: string;
  accountNo: string;
  amount: string;
  count: string;
  evidenceDate: string;
};

export type Errors = Partial<Record<keyof Draft, string>>;

const ACCOUNT = new RegExp(ACCOUNT_NO_PATTERN);

/** 모든 칸을 확인해 서버 행동의 입력으로 바꾼다. 서버가 같은 검사를 다시 한다. */
export function readDraft(d: Draft) {
  const errors: Errors = {};
  const need = (key: keyof Draft, ok: boolean, message: string) => {
    if (!ok) errors[key] = message;
  };
  const amount = parseAmount(d.amount);
  const count = d.method === "company_borne" ? parseCount(d.count) : parseCount("1");
  const payeeName = d.payeeName.trim();
  const accountNo = accountDigits(d.accountNo);
  need("title", d.title.trim() !== "", "무엇에 썼는지 적어 주세요.");
  need("method", d.method !== null && d.taxKindId !== null, "누구에게 주는지 골라 주세요.");
  need("payeeName", payeeName !== "", "받는 분을 적어 주세요.");
  need("bank", d.bank.trim() !== "", "은행을 적어 주세요.");
  need("accountNo", ACCOUNT.test(accountNo), "계좌 번호는 숫자 6~20자리예요.");
  if (!amount.ok) errors.amount = amount.message;
  if (!count.ok) errors.count = count.message;
  need("evidenceDate", d.evidenceDate !== "", "증빙 날짜를 골라 주세요.");
  if (Object.keys(errors).length > 0 || !amount.ok || !count.ok) {
    return { ok: false as const, errors };
  }
  return {
    ok: true as const,
    value: {
      title: d.title.trim(),
      payeeName,
      payeeBank: d.bank.trim(),
      payeeAccountNo: accountNo,
      // 예금주는 비우면 받는 분.
      payeeAccountHolder: d.holder.trim() || payeeName,
      supplyKrw: amount.value,
      taxKindId: d.taxKindId!,
      categoryId: d.categoryId!,
      recipientCount: count.value,
      evidenceDate: d.evidenceDate,
    },
  };
}

export const tooBig = (file: { size: number }) => file.size === 0 || file.size > EVIDENCE_MAX_BYTES;
export const FILE_MESSAGE = "PDF나 사진(10MB까지)만, 10개까지 올릴 수 있어요.";

const FIELD_MESSAGES: Record<string, string> = {
  file: FILE_MESSAGE,
  supplyKrw: "금액이 너무 커요.",
  taxKindId: "지금은 고를 수 없는 세금 종류예요. 화면을 새로 열어 주세요.",
};

const SETTING_MESSAGES: Record<string, string> = {
  tax_kinds: "세금 설정이 비어 있어요. 관리자에게 알려 주세요.",
  EVIDENCE_STORE: "파일 보관소 설정이 없어 파일을 올리지 못했어요. 관리자에게 알려 주세요.",
};

const MESSAGES: Record<string, string> = {
  NO_APPROVER: "결재할 사람이 없어 낼 수 없어요. 관리자에게 알려 주세요.",
  NO_PAYER: "지급할 사람이 없어 낼 수 없어요. 관리자에게 알려 주세요.",
  CONFLICT: "다른 곳에서 바뀌었어요. 화면을 새로 열어 주세요.",
  SETTING_INVALID: "회사 설정이 비어 있어요. 관리자에게 알려 주세요.",
  UNAUTHENTICATED: "다시 로그인해 주세요.",
  FORBIDDEN: "지금은 할 수 없어요.",
  NOT_FOUND: "찾을 수 없어요. 화면을 새로 열어 주세요.",
};

export function failText({ code, field }: { code: string; field?: string }): string {
  const table = { INVALID_INPUT: FIELD_MESSAGES, SETTING_INVALID: SETTING_MESSAGES }[code];
  const byField = table && field ? table[field] : undefined;
  return byField ?? MESSAGES[code] ?? "저장하지 못했어요. 적은 값을 확인해 주세요.";
}
