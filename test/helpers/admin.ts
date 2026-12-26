/** 관리자 설정 시험에서 표를 직접 고쳐 상황을 만든다. */
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import {
  roleCapabilities,
  settings,
  userRoles,
  users,
  approvalEvents,
  approvalSteps,
  expenses,
  expenseRounds,
} from "../../db/schema";
import { nextDocNo } from "../../src/flow/doc-no";
import type { Capability } from "../../src/flow/capabilities";
import { loadRoutes } from "../../src/flow/routes";
import type { SourceKind } from "../../src/flow/route-types";

/** 로그인할 수 있게 아이디와 해시 칸을 채운다. 해시는 어떤 비밀번호와도 안 맞는 값이다. */
export const makeLoginable = (db: Db) =>
  db.update(users).set({ loginId: sql`'user-' || ${users.id}`, passwordHash: "-" });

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
    .values({ key: "self_handling", value: { enabled } })
    .onConflictDoUpdate({ target: settings.key, set: { value: { enabled } } });
}

export type PinnedStep = {
  actorId: number;
  source: SourceKind;
  isPay?: boolean;
  teamId?: number;
  roleId?: number;
};

/**
 * 제출된 건의 회차와 결재 단계를 직접 넣는다(어긋난 상황을 만들 때).
 * 결재 순서는 그 회사의 기본 순서를 박는다. DB 불변식을 지켜야 커밋된다.
 */
export async function insertSubmitted(
  db: Db,
  input: {
    authorId: number;
    teamId: number;
    steps: PinnedStep[];
    at: Date;
    selfHandling?: boolean;
  },
) {
  const snapshot = (await db.transaction((tx) => loadRoutes(tx, "expense"))).at(-1)!;
  const content = {
    title: "강의료",
    payeeName: "홍길동",
    payeeBank: "국민은행",
    payeeAccountNo: "12345678904821",
    payeeAccountHolder: "홍길동",
    supplyKrw: 30_000,
    taxKindId: 1,
    categoryId: 1,
    recipientCount: 1,
    evidenceDate: "2026-12-01",
  };
  return db.transaction(async (tx) => {
    const [expense] = await tx
      .insert(expenses)
      .values({
        ...content,
        docNo: await nextDocNo(tx, { now: () => input.at }),
        authorId: input.authorId,
        status: "submitted",
        currentSeq: 1,
        round: 1,
        createdAt: input.at,
        updatedAt: input.at,
      })
      .returning();
    await tx.insert(expenseRounds).values({
      ...content,
      expenseId: expense!.id,
      round: 1,
      submittedAt: input.at,
      categoryName: "일반",
      vatDeductibility: "undetermined",
      teamId: input.teamId,
      teamName: "팀",
      selfHandling: input.selfHandling ?? false,
      taxInputs: {},
      vat: 0,
      withholding: 0,
      companyBorne: 0,
      payable: content.supplyKrw,
      formula: "-",
      routeSnapshot: snapshot,
    });
    const steps = await tx
      .insert(approvalSteps)
      .values(
        input.steps.map((s, i) => ({
          expenseId: expense!.id,
          round: 1,
          seq: i + 1,
          actorId: s.actorId,
          isPay: s.isPay === true,
          sourceKind: s.source,
          sourceTeamId: s.teamId,
          sourceRoleId: s.roleId,
        })),
      )
      .returning();
    return { expenseId: expense!.id, stepIds: steps.map((s) => s.id) };
  });
}

export const approveStep = (db: Db, stepId: number, actorId: number, at: Date) =>
  db.insert(approvalEvents).values({ stepId, kind: "approved", actorId, at });
