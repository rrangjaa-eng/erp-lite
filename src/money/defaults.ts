import type { Rates } from "./tax";
import { bp, won } from "./types";

/** 설정 표에 넣을 시드값. */
export const DEFAULT_RATES: Rates = {
  vat: { rate: bp(1000), unit: 1, mode: "round" },
  withholding: { rate: bp(330), unit: 10, mode: "floor", minimum: won(0) },
  companyBorne: {
    rate: bp(2200),
    unit: 10,
    mode: "floor",
    method: "gross_up",
    exemptPerPerson: won(50_000),
  },
};
