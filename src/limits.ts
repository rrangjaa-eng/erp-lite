export const MAX_WON = 1_000_000_000_000_000;
export const MAX_RECIPIENTS = 2_147_483_647;
export const LIST_ROW_LIMIT = 200;
/** 받는 계좌 번호: 숫자만 6~20자리. 입력 검증과 DB CHECK 가 같이 쓴다. */
export const ACCOUNT_NO_PATTERN = "^[0-9]{6,20}$";
export const PAY_DATE_MAX_AHEAD_DAYS = 31;
export const EVIDENCE_MAX_BYTES = 10 * 1024 * 1024;
export const EVIDENCE_MAX_FILES = 10;
