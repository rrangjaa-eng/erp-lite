/** 권한 증가 요청의 7일 기한(설정 §3-4). */
import { and, eq } from "drizzle-orm";
import type { Tx } from "../../db/client";
import { adminChangeRequests } from "../../db/schema";
import type { Clock } from "../time";

const REQUEST_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export const isExpired = (createdAt: Date, now: Clock) =>
  now.now().getTime() - createdAt.getTime() > REQUEST_TTL_MS;

export async function expireOldRequests(tx: Tx, now: Clock): Promise<number> {
  const pending = eq(adminChangeRequests.status, "pending");
  const rows = await tx.select().from(adminChangeRequests).where(pending);
  const old = rows.filter((r) => isExpired(r.createdAt, now));
  for (const row of old) {
    await tx
      .update(adminChangeRequests)
      .set({ status: "expired", decidedAt: now.now() })
      .where(and(eq(adminChangeRequests.id, row.id), pending));
  }
  return old.length;
}
