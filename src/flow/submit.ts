/** 내기: 결재 순서를 골라 사람으로 풀고, 그때의 근거를 새 회차로 남긴다. */
import { and, eq, isNull } from "drizzle-orm";
import type { Tx } from "../../db/client";
import {
  approvalSteps,
  evidenceFiles,
  expenseCategories,
  expenseRoundFiles,
  expenseRounds,
  expenses,
  taxKinds,
  teams,
  users,
} from "../../db/schema";
import { taxFor } from "./amounts";
import { AppError } from "./errors";
import { readSelfHandling, resolveRoute } from "./resolve";
import { chooseRoute, loadRoutes } from "./routes";

type Expense = typeof expenses.$inferSelect;

/** 새로 고를 수 있는 세금 종류·비목인가. 비목 이름을 돌려준다. */
export async function assertChoosable(
  tx: Tx,
  { taxKindId, categoryId }: { taxKindId: number; categoryId: number },
) {
  const [kind] = await tx
    .select({ id: taxKinds.id })
    .from(taxKinds)
    .where(and(eq(taxKinds.id, taxKindId), isNull(taxKinds.archivedAt)));
  if (!kind) throw new AppError("INVALID_INPUT", "taxKindId");
  const [category] = await tx
    .select({ name: expenseCategories.name })
    .from(expenseCategories)
    .where(and(eq(expenseCategories.id, categoryId), eq(expenseCategories.active, true)));
  if (!category) throw new AppError("INVALID_INPUT", "categoryId");
  return category.name;
}

/** 지금 내용에서 회차에 복사할 칸. */
const contentOf = (e: Expense) => ({
  title: e.title,
  payeeName: e.payeeName,
  payeeBank: e.payeeBank,
  payeeAccountNo: e.payeeAccountNo,
  payeeAccountHolder: e.payeeAccountHolder,
  supplyKrw: e.supplyKrw,
  taxKindId: e.taxKindId,
  categoryId: e.categoryId,
  recipientCount: e.recipientCount,
  evidenceDate: e.evidenceDate,
  vatDeductibility: e.vatDeductibility,
});

export async function prepareSubmit(tx: Tx, e: Expense, today: string, now: Date) {
  const categoryName = await assertChoosable(tx, e);
  const [author] = await tx
    .select({ teamId: users.teamId, teamName: teams.name })
    .from(users)
    .innerJoin(teams, eq(teams.id, users.teamId))
    .where(eq(users.id, e.authorId));
  const { teamId, teamName } = author!;
  const route = chooseRoute(await loadRoutes(tx, "expense"), {
    teamId,
    supply: e.supplyKrw,
    taxKindId: e.taxKindId,
    categoryId: e.categoryId,
  });
  const selfHandling = await readSelfHandling(tx);
  const resolved = await resolveRoute(tx, route, { id: e.authorId, teamId }, selfHandling);
  if (!resolved.ok) {
    const { reason, routeName, seq } = resolved;
    const code = reason === "NO_PAYER" ? "NO_PAYER" : "NO_APPROVER";
    throw new AppError(code, `${reason}:${routeName}:${seq ?? ""}`);
  }
  const { tax, inputs } = await taxFor(tx, e, today);
  const round = e.round + 1;
  const key = { expenseId: e.id, round };

  const write = async () => {
    await tx.insert(expenseRounds).values({
      ...key,
      ...contentOf(e),
      ...tax,
      taxInputs: inputs,
      submittedAt: now,
      categoryName,
      teamId,
      teamName,
      selfHandling,
      routeSnapshot: route,
    });
    const files = await tx
      .select({ fileId: evidenceFiles.id })
      .from(evidenceFiles)
      .where(and(eq(evidenceFiles.expenseId, e.id), eq(evidenceFiles.inNextRound, true)));
    if (files.length > 0) {
      await tx.insert(expenseRoundFiles).values(files.map((f) => ({ ...key, ...f })));
    }
    await tx.insert(approvalSteps).values(
      resolved.steps.map(({ source, ...step }) => ({ ...key, ...step, sourceKind: source })),
    );
  };
  return { patch: { round, currentSeq: 1 }, write };
}
