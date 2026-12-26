export type RoundMode = "floor" | "round" | "ceil";
export type RoundUnit = 1 | 10;

/** 끝처리의 유일한 자리. num ≥ 0, den > 0 인 분수를 unit 원 단위로 맞춘다. round 는 0.5 올림. */
export function roundFraction(num: bigint, den: bigint, unit: RoundUnit, mode: RoundMode): bigint {
  const step = den * BigInt(unit);
  const quotient = num / step;
  const rest = num % step;
  const up = mode === "ceil" ? rest > 0n : mode === "round" && rest * 2n >= step;
  return (up ? quotient + 1n : quotient) * BigInt(unit);
}
