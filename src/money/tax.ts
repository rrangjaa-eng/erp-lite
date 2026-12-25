import { MAX_RECIPIENTS } from "../limits";
import { exactText, rateText, roundText, wonText } from "./formula";
import { roundFraction, type RoundMode, type RoundUnit } from "./round";
import { MoneyError, won, type Bp, type Won } from "./types";

type RateRule = { rate: Bp; unit: RoundUnit; mode: RoundMode };

/** 기준일에 맞게 이미 고른, 세금 종류 하나의 값. 날짜 고르기는 부르는 쪽 일이다. */
export type TaxParams =
  | { method: "none" }
  | ({ method: "vat_added" } & RateRule)
  | ({ method: "withholding"; minimum: Won } & RateRule)
  | ({ method: "company_borne"; calc: "gross_up" | "flat"; exemptPerPerson: Won } & RateRule);

export type TaxRule = TaxParams["method"];
type ParamsOf<M extends TaxRule> = Extract<TaxParams, { method: M }>;

export type TaxInput = { supply: Won; recipients: number };

export type TaxResult = {
  vat: Won;
  withholding: Won;
  companyBorne: Won;
  payable: Won;
  formula: string;
};

const BASE = 10_000n;

function result(supply: Won, formula: string, parts: Partial<TaxResult> = {}): TaxResult {
  const zero = won(0);
  return { vat: zero, withholding: zero, companyBorne: zero, payable: supply, ...parts, formula };
}

/** 세액과 "식 = 끝처리 전 값 → 끝처리 후 값" 글자를 함께 만든다. */
function rounded(left: string, num: bigint, den: bigint, { unit, mode }: RateRule) {
  const amount = roundFraction(num, den, unit, mode);
  const text = `${left} = ${exactText(num, den)} → ${roundText(unit, mode)} ${wonText(amount)}`;
  return { amount, text };
}

/** 공급가 × 세율. 부가세와 원천징수가 함께 쓴다. */
function ofSupply(supply: Won, rule: RateRule) {
  const left = `${wonText(supply)} × ${rateText(rule.rate)}`;
  return rounded(left, BigInt(supply) * BigInt(rule.rate), BASE, rule);
}

function vatAdded(supply: Won, rule: ParamsOf<"vat_added">): TaxResult {
  const { amount, text } = ofSupply(supply, rule);
  const vat = won(Number(amount));
  const payable = won(supply + vat);
  const formula = `부가세 ${text}; 지급액 ${wonText(supply)} + ${wonText(vat)} = ${wonText(payable)}`;
  return result(supply, formula, { vat, payable });
}

function withheld(supply: Won, rule: ParamsOf<"withholding">): TaxResult {
  const { amount, text } = ofSupply(supply, rule);
  const waived = amount < BigInt(rule.minimum);
  const withholding = won(waived ? 0 : Number(amount));
  const payable = won(supply - withholding);
  const note = waived ? ` (최소 징수액 ${wonText(rule.minimum)} 미만이라 0원)` : "";
  const formula = `원천징수 ${text}${note}; 지급액 ${wonText(supply)} − ${wonText(withholding)} = ${wonText(payable)}`;
  return result(supply, formula, { withholding, payable });
}

/** 한 사람 몫의 대납 세액. 면제 판정은 방식과 무관하게 몫×10000 ≤ 기준×(10000−세율). */
function perPerson(share: bigint, rule: ParamsOf<"company_borne">) {
  const rate = BigInt(rule.rate);
  if (share * BASE <= BigInt(rule.exemptPerPerson) * (BASE - rate)) {
    const text = `${wonText(share)}은 면제(1인 기준 ${wonText(rule.exemptPerPerson)} 이하) 0원`;
    return { amount: 0n, text };
  }
  const grossUp = rule.calc === "gross_up";
  const left = `${wonText(share)} × ${rateText(rule.rate)}`;
  return rounded(
    grossUp ? `${left} ÷ ${rateText(10_000 - rule.rate)}` : left,
    share * rate,
    grossUp ? BASE - rate : BASE,
    rule,
  );
}

function companyBorne(supply: Won, recipients: number, rule: ParamsOf<"company_borne">): TaxResult {
  // 나머지 원은 앞사람부터 1원씩. 같은 몫끼리 두 묶음으로 셈해 인원만큼 돌지 않는다.
  const count = BigInt(recipients);
  const share = BigInt(supply) / count;
  const extra = BigInt(supply) % count;
  const groups = [
    { people: extra, share: share + 1n },
    { people: count - extra, share },
  ].filter((g) => g.people > 0n);

  let total = 0n;
  const lines = groups.map((g) => {
    const one = perPerson(g.share, rule);
    total += one.amount * g.people;
    return `${g.people.toLocaleString("en-US")}명: 1인 ${one.text}`;
  });
  const tax = won(Number(total));
  const formula = `회사 대납 ${lines.join(" / ")}; 합계 ${wonText(tax)} (회사 부담), 지급액 ${wonText(supply)}`;
  return result(supply, formula, { companyBorne: tax });
}

export function computeTax({ supply, recipients }: TaxInput, params: TaxParams): TaxResult {
  if (!Number.isInteger(recipients) || recipients < 1 || recipients > MAX_RECIPIENTS) {
    throw new MoneyError("RECIPIENTS_INVALID");
  }
  switch (params.method) {
    case "none":
      return result(supply, `세금 없음; 지급액 ${wonText(supply)}`);
    case "vat_added":
      return vatAdded(supply, params);
    case "withholding":
      return withheld(supply, params);
    case "company_borne":
      return companyBorne(supply, recipients, params);
    default: {
      const unknown: never = params;
      return unknown;
    }
  }
}
