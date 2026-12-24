import { and, desc, eq, lte } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "../../db/client";
import { settings } from "../../db/schema";
import type { Rates } from "../money/tax";
import { bp, won } from "../money/types";
import { AppError } from "./errors";

const rate = z.number().int().min(0).max(9999).transform(bp);
const amount = z.number().int().min(0).transform(won);
const rule = { rate, unit: z.literal([1, 10]), mode: z.enum(["floor", "round", "ceil"]) };

const SCHEMAS = {
  vat: z.object(rule),
  withholding: z.object({ ...rule, minimum: amount }),
  company_borne: z.object({
    ...rule,
    method: z.enum(["gross_up", "flat"]),
    exemptPerPerson: amount,
  }),
  approval_route: z.array(z.enum(["lead", "finance"])).min(1),
  allow_self_approval: z.boolean(),
  finance_officer_id: z.number().int().positive().nullable(),
  company_name: z.string().min(1),
};

type Key = keyof typeof SCHEMAS;

/** 그 날짜의 설정값. 없거나 틀리면 코드 기본값으로 메우지 않고 오류. */
export async function settingOn<K extends Key>(
  tx: Tx,
  key: K,
  date: string,
): Promise<z.output<(typeof SCHEMAS)[K]>> {
  const [row] = await tx
    .select({ value: settings.value })
    .from(settings)
    .where(and(eq(settings.key, key), lte(settings.validFrom, date)))
    .orderBy(desc(settings.validFrom))
    .limit(1);
  const parsed = row && SCHEMAS[key].safeParse(row.value);
  if (!parsed?.success) throw new AppError("SETTING_INVALID", key);
  return parsed.data as z.output<(typeof SCHEMAS)[K]>;
}

export async function ratesOn(tx: Tx, date: string): Promise<Rates> {
  return {
    vat: await settingOn(tx, "vat", date),
    withholding: await settingOn(tx, "withholding", date),
    companyBorne: await settingOn(tx, "company_borne", date),
  };
}
