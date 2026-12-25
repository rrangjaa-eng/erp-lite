/** 결재함이 읽는 것: 지금 내가 정할 수 있는 건의 목록과, 고른 한 건의 상세. */
import { asc, count, eq, or, sql } from "drizzle-orm";
import type { Tx } from "../../db/client";
import {
  expenseCategories,
  expenseRounds,
  expenses,
  roles,
  taxKinds,
  users,
} from "../../db/schema";
import { kstDate } from "../time";
import { loadActor, userWithTeam } from "./access";
import { storedAmounts } from "./amounts";
import { AppError } from "./errors";
import { lines, stepLabel } from "./expense-screen";
import { inboxFor, sendBackFor, type Actor } from "./permissions";
import { LIST_ROW_LIMIT } from "../limits";
import { receiverQualified } from "./qualify";
import { currentRound } from "./rounds";
import { getExpense, maskAccount, readShown, sumText } from "./queries";

const names = async (tx: Tx) =>
  new Map((await tx.select({ id: users.id, name: users.name }).from(users)).map((u) => [u.id, u.name]));

/** 내 차례(승인·반려)와, 승인이 끝나 내가 돌려보낼 수 있는 건. 먼저 낸 것부터. */
export async function inboxList(tx: Tx, who: Actor) {
  const actor = await loadActor(tx, who.id);
  // 상한을 넘으면 오래 기다린 것이 보여야 해서 순서는 SQL 에서 정한다.
  const rows = await readShown(
    tx,
    actor,
    or(inboxFor(actor), sendBackFor(actor)),
    LIST_ROW_LIMIT,
    asc(expenses.id),
  );
  const ids = rows.map((e) => e.id);
  const line = await lines(tx, ids);
  const kinds = await tx.select().from(taxKinds);
  const people = await names(tx);
  return rows.map((e) => {
    // 목록에 오른 건은 낸 건이라 이번 회차가 반드시 있다.
    const round = line.round(e)!;
    const amounts = storedAmounts(round);
    const kind = kinds.find((k) => k.id === round.taxKindId)!;
    return {
      id: e.id,
      version: e.version,
      docNo: e.docNo,
      // 지급 단계에서 내 차례면 돌려보낼 것, 그 밖에는 결재할 것.
      turn: line.seals(e).some((s) => s.current && s.isPay)
        ? ("send_back" as const)
        : ("approve" as const),
      title: round.title,
      payeeName: round.payeeName,
      authorName: people.get(e.authorId)!,
      submittedOn: kstDate(round.submittedAt),
      taxName: kind.name,
      method: kind.method,
      supplyKrw: round.supplyKrw,
      vat: amounts.vat,
      withholding: amounts.withholding,
      companyBorne: amounts.companyBorne,
      payable: amounts.payable,
      steps: line.seals(e),
    };
  });
}

/** 결재함 화면: 목록과, 상한과 상관없는 「내 차례(승인·반려)」의 건수·합계. */
export async function inboxScreen(tx: Tx, who: Actor) {
  const actor = await loadActor(tx, who.id);
  const [mine] = await tx
    .select({ count: count(), total: sumText(expenseRounds.payable) })
    .from(expenses)
    .innerJoin(expenseRounds, currentRound)
    .where(inboxFor(actor));
  return { rows: await inboxList(tx, actor), mine: mine! };
}

export type InboxRow = Awaited<ReturnType<typeof inboxList>>[number];

const EVENT_TEXT = {
  approved: "승인",
  rejected: "반려",
  sent_back: "돌려보냄",
  cancelled: "승인 취소",
  reassign: "넘김",
} as const;

const DECISIONS = ["approve", "reject", "send_back", "reassign"] as const;

/** 고른 한 건. 보는 범위와 할 수 있는 행동은 getExpense 가 정하고, 계좌는 가린 채로 나간다. */
export async function inboxDetail(tx: Tx, who: Actor, expenseId: number) {
  const found = await getExpense(tx, who, expenseId);
  const round = found.rounds.find((r) => r.round === found.round);
  if (!round || !found.amounts) throw new AppError("NOT_FOUND");
  const people = await names(tx);
  const roleRows = await tx.select().from(roles);
  const author = await userWithTeam(tx, found.authorId);
  const [category] = await tx
    .select({ name: expenseCategories.name })
    .from(expenseCategories)
    .where(eq(expenseCategories.id, round.categoryId));
  const labelled = found.steps.map((s) => ({
    ...s,
    label: stepLabel({
      source: s.sourceKind,
      isPay: s.isPay,
      roleName: roleRows.find((r) => r.id === s.sourceRoleId)?.name ?? null,
    }),
  }));
  const current = labelled.filter((s) => s.round === found.round);
  const actions = DECISIONS.filter((a) => found.actions.includes(a));
  const now = current.find((s) => s.seq === found.currentSeq);

  // 넘겨받을 수 있는 사람은 지출 관리 권한이 있어 넘기기가 열린 때만 읽는다.
  const candidates =
    now && actions.includes("reassign")
      ? await tx
          .select({ id: users.id, name: users.name })
          .from(users)
          .where(sql`${users.id} <> ${now.actorId} and ${receiverQualified(now.id, sql`${users.id}`)}`)
          .orderBy(asc(users.name))
      : [];

  const history = found.rounds.map((r) => {
    const mine = labelled.filter((s) => s.round === r.round);
    return {
      round: r.round,
      entries: [
        {
          text: `제출 · ${people.get(found.authorId)}`,
          on: kstDate(r.submittedAt),
          reason: null as string | null,
        },
        ...found.events.flatMap((event) => {
          const step = mine.find((s) => s.id === event.stepId);
          if (!step) return [];
          const to = event.kind === "reassign" ? ` → ${people.get(event.toActorId!)}` : "";
          return {
            text: `${EVENT_TEXT[event.kind]} · ${step.label} ${people.get(event.actorId)}${to}`,
            on: kstDate(event.at),
            reason: event.comment,
          };
        }),
      ],
    };
  });

  return {
    id: found.id,
    version: found.version,
    docNo: found.docNo,
    title: round.title,
    authorName: people.get(found.authorId)!,
    teamName: author.teamName,
    categoryName: category!.name,
    payeeName: round.payeeName,
    account: `${round.payeeBank} ${maskAccount(round).payeeAccountNo}`,
    evidenceDate: round.evidenceDate,
    supplyKrw: round.supplyKrw,
    payable: found.amounts.payable,
    formula: found.amounts.formula,
    steps: current.map((s) => ({
      seq: s.seq,
      isPay: s.isPay,
      label: s.label,
      name: people.get(s.actorId)!,
      done: s.approvedBy !== null,
      current: s.seq === found.currentSeq,
    })),
    files: found.evidence
      .filter((f) => found.roundFiles.some((r) => r.fileId === f.id && r.round === found.round))
      .map((f) => ({ id: f.id, fileName: f.fileName })),
    history,
    actions,
    candidates,
  };
}

export type InboxDetail = Awaited<ReturnType<typeof inboxDetail>>;
