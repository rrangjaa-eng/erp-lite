import { MAX_WON } from "../limits";

export type Won = number & { readonly __brand: "Won" };
/** 만분율 (3.3% = 330) */
export type Bp = number & { readonly __brand: "Bp" };

export type MoneyErrorCode =
  | "WON_NOT_INTEGER"
  | "WON_NEGATIVE"
  | "WON_TOO_LARGE"
  | "BP_INVALID"
  | "RECIPIENTS_INVALID";

export class MoneyError extends Error {
  constructor(readonly code: MoneyErrorCode) {
    super(code);
    this.name = "MoneyError";
  }
}

export function won(x: number): Won {
  if (!Number.isInteger(x)) throw new MoneyError("WON_NOT_INTEGER");
  if (x < 0) throw new MoneyError("WON_NEGATIVE");
  if (x > MAX_WON) throw new MoneyError("WON_TOO_LARGE");
  return (x + 0) as Won; // -0 → 0
}

export function bp(x: number): Bp {
  if (!Number.isInteger(x) || x < 0 || x >= 10_000) throw new MoneyError("BP_INVALID");
  return x as Bp;
}

/** 저장된 금액의 합. 중간 합은 BigInt, 결과가 상한을 넘으면 거부. */
export function sumWon(values: readonly number[]): Won {
  return won(Number(values.reduce((total, value) => total + BigInt(won(value)), 0n)));
}
