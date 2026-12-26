/** 권한 증가 요청의 승인·거절·만료(설정 §3-4). */
import { eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { adminChangeRequests, adminEvents } from "../../db/schema";
import type { Clock } from "../time";
import { capabilitiesOf, type Actor } from "./access";
import { runAdminChange, type AdminChange } from "./admin";
import { lockAdmin } from "./lock";
import { versionsOf } from "./admin-apply";
import { isExpired } from "./admin-expiry";
import { AppError } from "./errors";

export { expireOldRequests } from "./admin-expiry";

export type Decision = "approve" | "reject";
export type Decided = { status: "approved" | "rejected" | "expired" };

/** jsonb 는 키 순서를 안 지키므로 값끼리 비교한다. */
const sameVersions = (a: Record<string, number>, b: Record<string, number>) =>
  Object.keys(a).length === Object.keys(b).length &&
  Object.entries(a).every(([key, value]) => b[key] === value);

export function decideRequest(
  db: Db,
  actor: Actor,
  requestId: number,
  decision: Decision,
  now: Clock,
  reason?: string,
): Promise<Decided> {
  return db.transaction(async (tx) => {
    await lockAdmin(tx);
    // 요청을 읽기 전에 능력부터: 없으면 요청이 있든 없든 같은 FORBIDDEN.
    const caps = await capabilitiesOf(tx, actor.id);
    if (!caps.has("settings.roles")) throw new AppError("FORBIDDEN");
    const [request] = await tx
      .select()
      .from(adminChangeRequests)
      .where(eq(adminChangeRequests.id, requestId));
    if (!request) throw new AppError("NOT_FOUND");
    if (request.requestedBy === actor.id) throw new AppError("FORBIDDEN");
    if (request.status !== "pending") throw new AppError("INVALID_STATE");

    const change = request.change as AdminChange;
    const base = request.baseVersions as Record<string, number>;
    const stale = async () =>
      Object.keys(base).length > 0 && !sameVersions(base, await versionsOf(tx, change));
    let status: Decided["status"] = "rejected";
    if (isExpired(request.createdAt, now) || (await stale())) status = "expired";
    else if (decision === "approve") {
      // 승인자를 actor 로 같은 길을 다시 지난다.
      await runAdminChange(tx, actor.id, change, now, { reason, approving: true });
      status = "approved";
    }

    await tx
      .update(adminChangeRequests)
      .set({ status, decidedBy: actor.id, decidedAt: now.now(), reason })
      .where(eq(adminChangeRequests.id, requestId));
    await tx.insert(adminEvents).values({
      at: now.now(),
      actorId: actor.id,
      kind: "request_decision",
      target: `request:${requestId}`,
      after: { status },
      reason,
    });
    return { status };
  });
}
