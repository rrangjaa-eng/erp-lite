export const ERROR_CODES = [
  "UNAUTHENTICATED",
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
