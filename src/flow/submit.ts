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
} from "../../db/schema";
import { userWithTeam } from "./access";
import { taxFor } from "./amounts";
import { nextDocNo } from "./doc-no";
import { AppError } from "./errors";
import { readSelfHandling, resolveRoute } from "./resolve";
import { chooseRoute, loadRoutes } from "./routes";
import { todayKst, type Clock } from "../time";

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

type ContentKey =
  | "title"
  | "payeeName"
  | "payeeBank"
  | "payeeAccountNo"
  | "payeeAccountHolder"
  | "supplyKrw"
  | "taxKindId"
  | "categoryId"
  | "recipientCount"
  | "evidenceDate"
  | "vatDeductibility";

/** 내용 칸. 낼 때 회차에 복사하고, 지금 내용을 못 보는 사람에게는 회차의 것으로 덮는다. */
export const contentOf = (e: Pick<Expense, ContentKey>) => ({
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

export async function prepareSubmit(tx: Tx, e: Expense, clock: Clock) {
  const today = todayKst(clock);
  const now = clock.now();
  const categoryName = await assertChoosable(tx, e);
  const { teamId, teamName } = await userWithTeam(tx, e.authorId);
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
  // 번호는 처음 낼 때만. 내는 것이 모두 확인된 뒤에 잠근다.
  const docNo = e.round === 0 ? await nextDocNo(tx, clock) : undefined;
  return { patch: { round, currentSeq: 1, ...(docNo && { docNo }) }, write };
}
