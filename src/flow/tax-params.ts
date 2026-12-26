import { and, desc, eq, lte } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "../../db/client";
import { taxKindVersions, taxKinds } from "../../db/schema";
import type { TaxParams, TaxRule } from "../money/tax";
import { bp, won } from "../money/types";
import { AppError } from "./errors";

const rate = z.number().int().min(0).max(9999).transform(bp);
const amount = z.number().int().min(0).transform(won);
const rule = { rate, unit: z.literal([1, 10]), mode: z.enum(["floor", "round", "ceil"]) };

const SCHEMAS = {
  none: z.object({ method: z.literal("none") }),
  vat_added: z.object({ method: z.literal("vat_added"), ...rule }),
  withholding: z.object({ method: z.literal("withholding"), ...rule, minimum: amount }),
  company_borne: z.object({
    method: z.literal("company_borne"),
    ...rule,
    calc: z.enum(["gross_up", "flat"]),
    exemptPerPerson: amount,
  }),
} satisfies Record<TaxRule, z.ZodType<TaxParams>>;

const invalid = () => new AppError("SETTING_INVALID", "tax_kinds");

/** 저장된 값을 방식에 맞게 확인한다. 틀리면 코드 기본값으로 메우지 않고 오류. */
export function parseTaxParams(method: TaxRule, raw: unknown): TaxParams {
  const parsed = SCHEMAS[method].safeParse({ ...(typeof raw === "object" ? raw : {}), method });
  if (!parsed.success) throw invalid();
  return parsed.data;
}

/** 부가세는 증빙일, 나머지는 지급일 세율. */
export const rateDateOf = (
  method: TaxRule,
  dates: { evidenceDate: string; payDate: string },
): string => (method === "vat_added" ? dates.evidenceDate : dates.payDate);

/** 그 날짜의 세금 값. 보관한 종류도 지난 건을 위해 읽는다. */
export async function taxParamsOn(
  tx: Tx,
  taxKindId: number,
  dates: { evidenceDate: string; payDate: string },
) {
  const [kind] = await tx.select().from(taxKinds).where(eq(taxKinds.id, taxKindId));
  if (!kind) throw invalid();
  const rateDate = rateDateOf(kind.method, dates);
  const [version] = await tx
    .select()
    .from(taxKindVersions)
    .where(
      and(eq(taxKindVersions.kindId, taxKindId), lte(taxKindVersions.validFrom, rateDate)),
    )
    .orderBy(desc(taxKindVersions.validFrom))
    .limit(1);
  if (!version) throw invalid();
  return {
    taxKindName: kind.name,
    method: kind.method,
    validFrom: version.validFrom,
    params: parseTaxParams(kind.method, version.params),
    rateDate,
  };
}
