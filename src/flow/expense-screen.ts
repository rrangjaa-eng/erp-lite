/** 지출 화면이 읽는 것: 내 지출결의 목록, 쓰기 칸에 채울 값, 내기 전 미리보기. */
import { and, asc, count, eq, inArray, isNull, sql } from "drizzle-orm";
import type { z } from "zod";
import type { Tx } from "../../db/client";
import {
  approvalEvents,
  approvalSteps,
  expenseCategories,
  expenseRounds,
  expenses,
  payments,
  roles,
  taxKinds,
  users,
} from "../../db/schema";
import { kstDate, todayKst, type Clock } from "../time";
import { loadActor, userWithTeam } from "./access";
import { amountsOf, taxFor } from "./amounts";
import { AppError } from "./errors";
import { AUTHOR_STAGE } from "./machine";
import type { previewInput } from "./input";
import type { Actor } from "./permissions";
import { getExpense, readShown, revealAccount, sumText } from "./queries";
import { readSelfHandling, resolveRoute } from "./resolve";
import { chooseRoute, loadRoutes } from "./routes";
import type { SourceKind } from "./route-types";
import { assertChoosable } from "./submit";

/** 화면을 여는 것도 쓸 수 있는 사람만. 다른 것을 읽기 전에 확인한다. */
async function creator(tx: Tx, who: Actor): Promise<Actor> {
  const actor = await loadActor(tx, who.id);
  if (!actor.caps.has("expense.create")) throw new AppError("FORBIDDEN");
  return actor;
}

type StepRef = { source: SourceKind; isPay: boolean; roleName: string | null };

const SOURCE_LABELS: Record<Exclude<SourceKind, "role">, string> = {
  team_lead: "팀장",
  person: "지정 결재",
  backup: "대신 승인",
  pay_fallback: "지급",
  self: "본인 처리",
};

/** 결재 줄 한 칸의 이름. 본인 처리는 지급 칸에서도 본인 처리라고 말한다. */
export function stepLabel({ source, isPay, roleName }: StepRef): string {
  if (source === "self") return SOURCE_LABELS.self;
  if (isPay) return "지급";
  return source === "role" ? (roleName ?? "역할") : SOURCE_LABELS[source];
}

async function roundSteps(tx: Tx, ids: number[]) {
  return tx
    .select({
      id: approvalSteps.id,
      expenseId: approvalSteps.expenseId,
      seq: approvalSteps.seq,
      isPay: approvalSteps.isPay,
      source: approvalSteps.sourceKind,
      actorId: approvalSteps.actorId,
      approvedBy: approvalSteps.approvedBy,
      name: users.name,
      roleName: roles.name,
    })
    .from(approvalSteps)
    .innerJoin(
      expenses,
      and(eq(expenses.id, approvalSteps.expenseId), eq(expenses.round, approvalSteps.round)),
    )
    .innerJoin(users, eq(users.id, approvalSteps.actorId))
    .leftJoin(roles, eq(roles.id, approvalSteps.sourceRoleId))
    .where(inArray(approvalSteps.expenseId, ids))
    .orderBy(asc(approvalSteps.seq));
}

type Step = Awaited<ReturnType<typeof roundSteps>>[number];

/** 그 건들의 결재 줄 도장과 이번 회차 제출본을 읽어, 건마다 꺼내는 함수를 준다. */
export async function lines(tx: Tx, ids: number[]) {
  const rounds = await tx
    .select()
    .from(expenseRounds)
    .where(inArray(expenseRounds.expenseId, ids));
  const steps = await roundSteps(tx, ids);
  return {
    steps,
    round: (e: { id: number; round: number }) =>
      rounds.find((r) => r.expenseId === e.id && r.round === e.round),
    seals: (e: { id: number; currentSeq: number | null }, paid = false) =>
      steps
        .filter((s) => s.expenseId === e.id)
        .map((s) => ({
          seq: s.seq,
          isPay: s.isPay,
          label: stepLabel(s),
          name: s.name,
          done: s.isPay ? paid : s.approvedBy !== null,
          current: s.seq === e.currentSeq,
        })),
  };
}

/** 반려·돌려보내기의 마지막 기록. 화면에 보여 줄 글일 뿐 상태는 상태 칸에서 읽는다. */
async function returns(tx: Tx, steps: readonly Step[]) {
  const rows = await tx
    .select({
      stepId: approvalEvents.stepId,
      actorId: approvalEvents.actorId,
      name: users.name,
      reason: approvalEvents.comment,
    })
    .from(approvalEvents)
    .innerJoin(users, eq(users.id, approvalEvents.actorId))
    .where(
      and(
        inArray(
          approvalEvents.stepId,
          steps.map((s) => s.id),
        ),
        inArray(approvalEvents.kind, ["rejected", "sent_back"]),
      ),
    )
    .orderBy(asc(approvalEvents.id));
  return new Map(
    rows.map((row) => {
      const step = steps.find((s) => s.id === row.stepId)!;
      // 단계 담당자가 아니면 지출 관리 권한으로 돌려보낸 것이다.
      const label = row.actorId === step.actorId ? stepLabel(step) : "지출 관리";
      return [step.expenseId, { label, name: row.name, reason: row.reason ?? "" }];
    }),
  );
}

/** 내 것 전부의 건수·지급 합계. 목록은 행 수 상한이 있어 거기서 셈하지 않는다. */
async function mySummary(tx: Tx, actor: Actor, month: string) {
  const mine = eq(expenses.authorId, actor.id);
  const statuses = await tx
    .select({ status: expenses.status, n: count() })
    .from(expenses)
    .where(mine)
    .groupBy(expenses.status);
  const of = (stage: (typeof AUTHOR_STAGE)[keyof typeof AUTHOR_STAGE]) =>
    statuses.reduce((sum, s) => sum + (AUTHOR_STAGE[s.status] === stage ? s.n : 0), 0);
  const [live] = await tx
    .select({
      thisMonth: sql<number>`count(*) filter (where to_char(${payments.payDate}, 'YYYY-MM') = ${month})::int`,
      total: sumText(payments.payable),
    })
    .from(payments)
    .innerJoin(expenses, eq(expenses.id, payments.expenseId))
    .where(and(mine, isNull(payments.cancelledAt)));
  return {
    going: of("going"),
    returned: of("returned"),
    paid: { count: of("done"), ...live! },
  };
}

/** 내가 쓴 지출결의. 금액과 식은 저장된 값(지급, 없으면 낸 회차)이고 다시 셈하지 않는다. */
export async function myExpenses(tx: Tx, who: Actor, clock: Clock) {
  const actor = await creator(tx, who);
  const rows = await readShown(tx, actor, eq(expenses.authorId, actor.id));
  const ids = rows.map((e) => e.id);
  const paid = await tx
    .select()
    .from(payments)
    .where(and(inArray(payments.expenseId, ids), isNull(payments.cancelledAt)));
  const line = await lines(tx, ids);
  const returned = await returns(tx, line.steps);

  const items = rows.map((e) => {
    const round = line.round(e);
    const live = paid.filter((p) => p.expenseId === e.id);
    const stage = AUTHOR_STAGE[e.status];
    // 반려된 건은 결재 중이 아니지만, 무엇이 돌아왔는지는 낸 값으로 보여 준다.
    const sent = stage === "returned" ? round : undefined;
    const amounts = sent ?? amountsOf(e.status, round, live);
    const shown = sent ?? e;
    return {
      id: e.id,
      version: e.version,
      docNo: e.docNo,
      status: e.status,
      stage,
      title: shown.title,
      payeeName: shown.payeeName,
      supplyKrw: shown.supplyKrw,
      payable: amounts?.payable ?? null,
      formula: amounts?.formula ?? null,
      submittedOn: round ? kstDate(round.submittedAt) : null,
      paidOn: live[0]?.payDate ?? null,
      returned: stage === "returned" ? (returned.get(e.id) ?? null) : null,
      steps: line.seals(e, stage === "done"),
    };
  });
  return { items, ...(await mySummary(tx, actor, todayKst(clock).slice(0, 7))) };
}

export type MyScreen = Awaited<ReturnType<typeof myExpenses>>;
export type MyExpense = MyScreen["items"][number];

/** 고칠 수 있는 내 것(작성 중·반려)만. 그 밖은 없는 것과 같다. */
async function editable(tx: Tx, actor: Actor, expenseId: number) {
  const found = await getExpense(tx, actor, expenseId);
  const mine = found.authorId === actor.id && found.actions.includes("edit");
  if (!mine) throw new AppError("NOT_FOUND");
  const account = await revealAccount(tx, actor, expenseId);
  const returned = AUTHOR_STAGE[found.status] === "returned" ? await roundSteps(tx, [expenseId]) : [];
  return {
    id: found.id,
    version: found.version,
    title: found.title,
    payeeName: found.payeeName,
    payeeBank: account.bank,
    payeeAccountNo: account.accountNo,
    payeeAccountHolder: account.holder,
    supplyKrw: found.supplyKrw,
    taxKindId: found.taxKindId,
    categoryId: found.categoryId,
    recipientCount: found.recipientCount,
    evidenceDate: found.evidenceDate,
    returned: (await returns(tx, returned)).get(expenseId) ?? null,
    files: found.evidence.map((f) => ({
      id: f.id,
      fileName: f.fileName,
      inNextRound: f.inNextRound === true,
      account: f.isAccountDoc,
      // 낸 적 없는 파일은 빼면 지워진다.
      sent: found.roundFiles.some((r) => r.fileId === f.id),
    })),
  };
}

export async function formOptions(tx: Tx, who: Actor, clock: Clock, expenseId?: number) {
  const actor = await creator(tx, who);
  const kinds = await tx
    .select({ id: taxKinds.id, name: taxKinds.name, method: taxKinds.method })
    .from(taxKinds)
    .where(isNull(taxKinds.archivedAt))
    .orderBy(asc(taxKinds.id));
  const categories = await tx
    .select({ id: expenseCategories.id, name: expenseCategories.name })
    .from(expenseCategories)
    .where(eq(expenseCategories.active, true))
    .orderBy(asc(expenseCategories.id));
  const expense = expenseId === undefined ? null : await editable(tx, actor, expenseId);
  return { kinds, categories, today: todayKst(clock), expense };
}

export type FormData = Awaited<ReturnType<typeof formOptions>>;

/** 지금 적은 값으로 내면 얼마를 보내고 누가 결재하는지. 낼 때와 같은 함수로 셈하고 아무것도 안 쓴다. */
export async function previewExpense(
  tx: Tx,
  who: Actor,
  clock: Clock,
  data: z.output<typeof previewInput>,
) {
  const actor = await creator(tx, who);
  await assertChoosable(tx, data);
  const { tax } = await taxFor(tx, data, todayKst(clock));
  const { teamId } = await userWithTeam(tx, actor.id);
  const { supplyKrw: supply, taxKindId, categoryId } = data;
  const picked = chooseRoute(await loadRoutes(tx, "expense"), {
    teamId,
    supply,
    taxKindId,
    categoryId,
  });
  const selfHandling = await readSelfHandling(tx);
  const resolved = await resolveRoute(tx, picked, { id: actor.id, teamId }, selfHandling);
  if (!resolved.ok) {
    const reason = resolved.reason === "NO_PAYER" ? ("NO_PAYER" as const) : ("NO_APPROVER" as const);
    return { tax, route: { ok: false as const, reason } };
  }
  const people = await tx.select({ id: users.id, name: users.name }).from(users);
  const roleRows = await tx.select({ id: roles.id, name: roles.name }).from(roles);
  const steps = resolved.steps.map((s) => ({
    seq: s.seq,
    isPay: s.isPay,
    label: stepLabel({
      ...s,
      roleName: roleRows.find((r) => r.id === s.sourceRoleId)?.name ?? null,
    }),
    name: people.find((p) => p.id === s.actorId)!.name,
  }));
  return { tax, route: { ok: true as const, steps } };
}

export type Preview = Awaited<ReturnType<typeof previewExpense>>;
