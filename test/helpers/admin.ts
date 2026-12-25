/** 관리자 설정 시험에서 표를 직접 고쳐 상황을 만든다. */
import { and, eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import {
  roleCapabilities,
  settings,
  userRoles,
  users,
  approvalEvents,
  approvalSteps,
  expenses,
} from "../../db/schema";
import type { Capability } from "../../src/flow/capabilities";
import { loadRoutes } from "../../src/flow/routes";
import type { SourceKind } from "../../src/flow/route-types";

export const deactivate = (db: Db, userId: number) =>
  db.update(users).set({ active: false }).where(eq(users.id, userId));

export const unassign = (db: Db, userId: number, roleId: number) =>
  db.delete(userRoles).where(and(eq(userRoles.userId, userId), eq(userRoles.roleId, roleId)));

export const dropCapability = (db: Db, roleId: number, cap: Capability) =>
  db
    .delete(roleCapabilities)
    .where(and(eq(roleCapabilities.roleId, roleId), eq(roleCapabilities.capability, cap)));

export async function setSelfHandling(db: Db, enabled: boolean) {
  await db
    .insert(settings)
    .values({ key: "self_handling", value: { enabled }, validFrom: "1900-01-01" })
    .onConflictDoUpdate({
      target: [settings.key, settings.validFrom],
      set: { value: { enabled } },
    });
}

export type PinnedStep = {
  actorId: number;
  source: SourceKind;
  isPay?: boolean;
  teamId?: number;
  roleId?: number;
};

/**
 * 제출된 건을 결재 단계까지 직접 넣는다. 지금 지출 흐름은 아직 새 결재선을 쓰지 않는다(과제 10).
 * 결재 순서는 그 회사의 기본 순서를 박는다.
 */
export async function insertSubmitted(
  db: Db,
  input: {
    authorId: number;
    teamId: number;
    steps: PinnedStep[];
    at: Date;
    selfHandling?: boolean;
    status?: "submitted" | "approved";
  },
) {
  const snapshot = (await db.transaction((tx) => loadRoutes(tx, "expense"))).at(-1)!;
  const status = input.status ?? "submitted";
  const [expense] = await db
    .insert(expenses)
    .values({
      authorId: input.authorId,
      title: "강의료",
      payeeName: "홍길동",
      payeeBank: "국민은행",
      payeeAccountNo: "12345678904821",
      payeeAccountHolder: "홍길동",
      supplyKrw: 30_000,
      taxRule: "none",
      recipientCount: 1,
      evidenceDate: "2026-12-01",
      status,
      currentSeq: status === "submitted" ? 1 : null,
      round: 1,
      selfHandling: input.selfHandling ?? false,
      submitTeamId: input.teamId,
      routeSnapshot: snapshot,
      submittedAt: input.at,
      createdAt: input.at,
      updatedAt: input.at,
    })
    .returning();
  const steps = await db
    .insert(approvalSteps)
    .values(
      input.steps.map((s, i) => ({
        expenseId: expense!.id,
        round: 1,
        seq: i + 1,
        approverRole: "lead" as const,
        approverId: s.actorId,
        actorId: s.actorId,
        isPay: s.isPay === true,
        sourceKind: s.source,
        sourceTeamId: s.teamId,
        sourceRoleId: s.roleId,
      })),
    )
    .returning();
  return { expenseId: expense!.id, stepIds: steps.map((s) => s.id) };
}

export const approveStep = (db: Db, stepId: number, actorId: number, at: Date) =>
  db.insert(approvalEvents).values({ stepId, kind: "approved", actorId, at });
