import { z } from "zod";
import { VAT_DEDUCTIBILITY } from "../../db/schema";
import {
  ACCOUNT_NO_PATTERN,
  EVIDENCE_MAX_BYTES,
  LIST_ROW_LIMIT,
  MAX_RECIPIENTS,
  MAX_WON,
} from "../limits";
import { won } from "../money/types";
import { kstDate, todayKst, type Clock } from "../time";
import { AppError } from "./errors";

/** 정수 또는 숫자만 있는 글자. 빈 값·콤마·지수 표기는 받지 않는다. */
const integer = (min: number, max: number) =>
  z
    .union([z.number(), z.string().regex(/^\d+$/).transform(Number)])
    .pipe(z.number().int().min(min).max(max));

const text = z.string().trim().min(1).max(200);

/**
 * 사유의 「빈 값」 글자: 유니코드 White_Space + U+FEFF. 로캘에 기대지 않게 하나씩 적는다.
 * DB 의 has_text(0001_guards.sql)가 같은 목록이고, reason-text.test.ts 가 모든 글자를 맞대 본다.
 */
const BLANK =
  "[\\u0009-\\u000D\\u0020\\u0085\\u00A0\\u1680\\u2000-\\u200A\\u2028\\u2029\\u202F\\u205F\\u3000\\uFEFF]";
const BLANK_ENDS = new RegExp(`^${BLANK}+|${BLANK}+$`, "g");
export const trimText = (value: string): string => value.replace(BLANK_ENDS, "");
export const hasText = (value: string): boolean => trimText(value) !== "";
/** 빈 사유는 여기서 통과시키고 transition 이 COMMENT_REQUIRED 로 알린다. */
const reasonText = z.string().transform(trimText).pipe(z.string().max(1000));
const id = integer(1, 2_147_483_647);

export const expenseInput = z.object({
  title: text,
  payeeName: text,
  payeeBank: text,
  payeeAccountNo: z.string().trim().regex(new RegExp(ACCOUNT_NO_PATTERN)),
  payeeAccountHolder: text,
  supplyKrw: integer(0, MAX_WON).transform(won),
  taxKindId: id,
  categoryId: id,
  recipientCount: integer(1, MAX_RECIPIENTS),
  evidenceDate: z.iso.date(),
});

/** version 은 화면이 보고 있던 값. 그 사이 바뀌었으면 CONFLICT. */
/** 내기 전 미리보기에 필요한 칸만. 낼 때와 같은 검사를 쓴다. */
export const previewInput = expenseInput.pick({
  supplyKrw: true,
  taxKindId: true,
  categoryId: true,
  recipientCount: true,
  evidenceDate: true,
});
/** 쓰기 칸에 채울 값. expenseId 가 없으면 새로 쓰기. */
export const formInput = z.object({ expenseId: id.optional() }).default({});

export const refInput = z.object({ expenseId: id, version: id });
export const editInput = expenseInput.extend(refInput.shape);
export const rejectInput = refInput.extend({ comment: reasonText });
export const cancelPaymentInput = refInput.extend({ reason: reasonText });
export const vatInput = refInput.extend({ value: z.enum(VAT_DEDUCTIBILITY) });
export const sendBackInput = refInput.extend({ reason: reasonText });
export const reassignInput = refInput.extend({ toUserId: id });
const amount = integer(0, MAX_WON).transform(won);
/** 지급 화면이 본 예상값 묶음(지출 §5-2). */
const expectedInput = z.object({
  round: id,
  payDate: z.iso.date(),
  taxKindId: id,
  validFrom: z.iso.date(),
  vat: amount,
  withholding: amount,
  companyBorne: amount,
  payable: amount,
});
export const payInput = refInput.extend({ payDate: z.iso.date(), expected: expectedInput });
export const payManyInput = z.object({
  items: z
    .array(refInput.extend({ expected: expectedInput }))
    .min(1)
    .max(LIST_ROW_LIMIT),
  payDate: z.iso.date(),
});
export const payPreviewInput = z.object({
  expenseIds: z.array(id).min(1).max(LIST_ROW_LIMIT),
  payDate: z.iso.date(),
});
export const expenseRefInput = z.object({ expenseId: id });
/** round 를 안 주면 지금 볼 것(고치는 작성자는 지금 내용). */
export const revealAccountInput = expenseRefInput.extend({ round: id.optional() });
export const fileRefInput = z.object({ id });
export const detachInput = refInput.extend({ fileId: id });
export const reattachInput = detachInput;

/** 화면이 보낸 이름을 그대로 저장하므로, 고쳐 주지 않고 이상한 이름은 거부한다. */
const fileName = (name: string) =>
  name.length >= 1 &&
  name.length <= 200 &&
  !/[\u0000-\u001f\u007f/\\]/.test(name) &&
  Buffer.from(name).toString() === name;
export const attachInput = z.preprocess(
  (raw) => (raw instanceof FormData ? Object.fromEntries(raw) : raw),
  refInput.extend({
    /** 올린 칸. 「통장 사본」 칸(account)으로 올린 파일만 계좌 증빙이고, 뒤에 바꾸지 못한다. */
    slot: z.enum(["receipt", "account"]),
    file: z
      .instanceof(File)
      .refine((f) => f.size >= 1 && f.size <= EVIDENCE_MAX_BYTES && fileName(f.name)),
  }),
);
/** 모양이 틀려도 login 이 같은 답을 주도록 글자인지만 본다. */
export const loginInput = z.object({ loginId: z.string(), password: z.string() });
export const devLoginInput = z.object({ userId: id });

export function parseInput<S extends z.ZodType>(schema: S, raw: unknown): z.output<S> {
  const parsed = schema.safeParse(raw);
  if (!parsed.success) {
    const field = parsed.error.issues[0]?.path[0];
    throw new AppError("INVALID_INPUT", field === undefined ? undefined : String(field));
  }
  return parsed.data;
}

/** 지급일: 마지막 제출일(KST) 이상, 오늘(KST) 이하(D-018). */
export function assertPayDate(
  payDate: string | undefined,
  submittedAt: Date,
  clock: Clock,
): asserts payDate is string {
  if (!payDate || payDate < kstDate(submittedAt) || payDate > todayKst(clock)) {
    throw new AppError("INVALID_INPUT", "payDate");
  }
}

/** 아직 시작하지 않은 세율은 바뀔 수 있어 확정에 쓰지 않는다(지출 §5-2). 미래는 미리보기만. */
export function assertRateStarted(rateDate: string, clock: Clock) {
  if (rateDate > todayKst(clock)) throw new AppError("TAX_DATE_IN_FUTURE");
}

/** 설정 화면의 id. 화면이 숫자로 보내므로 글자는 받지 않는다. */
const rowId = z.number().int().min(1).max(2_147_483_647);
/** 「사람」 칸 전체. userId 가 없으면 새 사람이다. 이름 검사는 admin-apply 가 문구와 함께 한다. */
export const personInput = z.object({
  userId: rowId.optional(),
  version: rowId.optional(),
  name: z.string().max(200),
  teamId: rowId,
  active: z.boolean(),
  roleIds: z.array(rowId).max(100),
  /** 빈 글자는 아이디를 지움, 없으면 그대로. 모양 검사는 admin-apply 가 한다. */
  loginId: z.string().max(200).optional(),
});
/** 길이 규칙과 문구는 setPassword 가 본다. */
export const passwordSetInput = z.object({ userId: rowId, password: z.string() });
export const undoInput = z.object({ eventId: rowId });
/** 「팀」 칸 전체. teamId 가 없으면 새 팀이다. */
export const teamInput = z.object({
  teamId: rowId.optional(),
  version: rowId.optional(),
  name: z.string().max(200),
  leadUserId: rowId.nullable(),
});
export const teamRefInput = z.object({ teamId: rowId, version: rowId });
/** 본인 처리 스위치. 한 번도 안 바꾼 설정의 version 은 0. */
export const selfHandlingInput = z.object({
  enabled: z.boolean(),
  version: z.number().int().min(0).max(2_147_483_647),
});
export const decisionInput = z.object({
  requestId: rowId,
  decision: z.enum(["approve", "reject"]),
});
