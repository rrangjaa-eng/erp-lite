export const ERROR_CODES = [
  "UNAUTHENTICATED",
  "LOGIN_FAILED",
  "FORBIDDEN",
  "NOT_FOUND",
  "CONFLICT",
  "INVALID_STATE",
  "INVALID_INPUT",
  "COMMENT_REQUIRED",
  "NO_APPROVER",
  "NO_PAYER",
  "ALREADY_APPROVED",
  "HAS_HISTORY",
  "SETTING_INVALID",
  "STEP_NOT_QUALIFIED",
  "LAST_KEY",
  "ALREADY_INSTALLED",
  "ROUTE_INVALID",
  "TAX_DATE_IN_FUTURE",
  "AMOUNT_CHANGED",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export class AppError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly field?: string,
  ) {
    super(field ? `${code} (${field})` : code);
    this.name = "AppError";
  }
}

export type Result<T> = { ok: true; data: T } | { ok: false; code: ErrorCode; field?: string };

/** AppError 만 결과로 바꾼다. 그 밖의 오류는 그대로 올린다. */
export async function result<T>(run: () => Promise<T>): Promise<Result<T>> {
  try {
    return { ok: true, data: await run() };
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    const { code, field } = error;
    return { ok: false, code, ...(field && { field }) };
  }
}
