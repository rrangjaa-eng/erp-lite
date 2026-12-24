import { z } from "zod";
import { TAX_RULES } from "../../db/schema";
import {
  ACCOUNT_NO_PATTERN,
  LIST_ROW_LIMIT,
  MAX_RECIPIENTS,
  MAX_WON,
  PAY_DATE_MAX_AHEAD_DAYS,
} from "../limits";
import { won } from "../money/types";
import { addDays, kstDate, todayKst, type Clock } from "../time";
import { AppError } from "./errors";

/** 정수 또는 숫자만 있는 글자. 빈 값·콤마·지수 표기는 받지 않는다. */
const integer = (min: number, max: number) =>
  z
    .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.number().int().min(min).max(max));

const text = z.string().trim().min(1).max(200);
const id = integer(1, 2_147_483_647);

export const expenseInput = z.object({
  title: text,
  payeeName: text,
  payeeBank: text,
  payeeAccountNo: z.string().trim().regex(new RegExp(ACCOUNT_NO_PATTERN)),
  payeeAccountHolder: text,
  supplyKrw: integer(0, MAX_WON).transform(won),
  taxRule: z.enum(TAX_RULES),
  recipientCount: integer(1, MAX_RECIPIENTS),
  evidenceDate: z.iso.date(),
});

/** version 은 화면이 보고 있던 값. 그 사이 바뀌었으면 CONFLICT. */
export const refInput = z.object({ expenseId: id, version: id });
export const editInput = expenseInput.extend(refInput.shape);
// 빈 사유는 여기서 통과시키고 transition 이 COMMENT_REQUIRED 로 알린다.
export const rejectInput = refInput.extend({ comment: z.string().trim().max(1000) });
export const cancelPaymentInput = refInput.extend({ reason: z.string().trim().max(1000) });
export const payInput = refInput.extend({ payDate: z.iso.date() });
export const payManyInput = z.object({
  items: z.array(refInput).min(1).max(LIST_ROW_LIMIT),
  payDate: z.iso.date(),
});
export const expenseRefInput = z.object({ expenseId: id });
export const devLoginInput = z.object({ userId: id });

export function parseInput<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    throw new AppError("INVALID_INPUT", field === undefined ? undefined : String(field));
  }
  return parsed.data;
}

/** 지급일: 마지막 제출일(KST) 이상, 오늘(KST)+31일 이하. */
export function assertPayDate(
  payDate: string | undefined,
  submittedAt: Date,
  clock: Clock,
): asserts payDate is string {
  const latest = addDays(todayKst(clock), PAY_DATE_MAX_AHEAD_DAYS);
  if (!payDate || payDate < kstDate(submittedAt) || payDate > latest) {
    throw new AppError("INVALID_INPUT", "payDate");
  }
}
