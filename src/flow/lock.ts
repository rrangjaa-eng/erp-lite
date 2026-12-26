/**
 * 회사 단위 잠금 하나(설정 §6-2). 자격을 바꾸는 쪽은 혼자(adminWrite), 자격을 보고 쓰는 쪽은
 * 함께(지출 전환) 잡는다. 그래서 확인과 쓰기 사이에 관리자 변경이 끼지 못한다.
 */
import { sql } from "drizzle-orm";
import type { Tx } from "../../db/client";

const ADMIN_LOCK = 4_201_001;

export const lockAdmin = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(${ADMIN_LOCK})`);

/** 지출 전환끼리는 막지 않는다. 잠근 뒤의 질의는 먼저 커밋된 관리자 변경을 본다. */
export const lockQualifications = (tx: Tx) =>
  tx.execute(sql`select pg_advisory_xact_lock_shared(${ADMIN_LOCK})`);

const DOC_NO_LOCK = 4_201_002;

/** 문서 번호를 붙이는 제출끼리만 차례로. */
export const lockDocNo = (tx: Tx) => tx.execute(sql`select pg_advisory_xact_lock(${DOC_NO_LOCK})`);
