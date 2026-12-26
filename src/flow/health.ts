/** 배포 확인(/api/health): DB 한 줄 조회. 실패해도 주소·오류 원문은 내보내지 않는다. */
import { sql } from "drizzle-orm";
import { getDb, type Db } from "../../db/client";

export async function healthResponse(open: () => Db = getDb) {
  try {
    await open().execute(sql`SELECT 1`);
    return Response.json({ ok: true });
  } catch (error) {
    // 로그에는 오류 코드만 남긴다(ECONNREFUSED, 28P01 …).
    const cause = (error as { cause?: { code?: unknown } }).cause;
    console.error("health: DB 연결 실패", cause?.code ?? "");
    return Response.json({ ok: false }, { status: 503 });
  }
}
