/**
 * 결정 기록 표: (단계의 상태 × 기록 종류 × 누가). 표에 없는 조합은 거부하고 아무것도 안 바뀐다.
 * 받아들인 기록은 상태 칸(approved_by·status·current_seq)을 같이 고친다. 직접 SQL 과 앱 길이 같다.
 */
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approvalEvents, approvalSteps, expenses } from "../../db/schema";
import type { Tx } from "../../db/client";
import { AppError } from "../../src/flow/errors";
import { transition } from "../../src/flow/transition";
import { fixedClock } from "../helpers/clock";
import { openTestDb } from "../helpers/db";
import { approveAll, draft } from "../helpers/flow";

const clock = fixedClock("2026-12-24T03:00:00Z");

const KINDS = ["approved", "rejected", "sent_back", "cancelled"] as const;
type Kind = (typeof KINDS)[number];
const ACTION = {
  approved: "approve",
  rejected: "reject",
  sent_back: "send_back",
  cancelled: "cancel_approval",
} as const;
const WHO = ["holder", "admin", "author", "stranger"] as const;
type Who = (typeof WHO)[number];

let t: Awaited<ReturnType<typeof openTestDb>>;
let u: Awaited<ReturnType<typeof t.reset>>;

beforeAll(async () => {
  t = await openTestDb();
});
afterAll(() => t.sql.end());

type Draft = Awaited<ReturnType<typeof draft>>;
/** 기본 회사의 결재 줄: 1 팀장 · 2 경영관리 · 3 지급(경영관리). */
type Seq = 1 | 2 | 3;
type After = { status: string; currentSeq: number | null; approvedBy: (Who | "lead" | "officer" | null)[] };
type Legal = { kind: Kind; on: Seq; by: Who[]; after: After };

const state = (status: string, currentSeq: number | null, a: "lead" | null, b: "officer" | null): After => ({
  status,
  currentSeq,
  approvedBy: [a, b, null],
});

const lead1 = (e: Draft) => e.run(u.lead, "approve");
const all = (e: Draft) => approveAll(t.db, e);

const SITUATIONS: { name: string; reach: (e: Draft) => Promise<unknown>; legal: Legal[] }[] = [
  {
    name: "결재 중, 1단계 차례",
    reach: async () => {},
    legal: [
      { kind: "approved", on: 1, by: ["holder"], after: state("submitted", 2, "lead", null) },
      { kind: "rejected", on: 1, by: ["holder", "admin"], after: state("rejected", null, null, null) },
    ],
  },
  {
    name: "결재 중, 2단계 차례(1단계 승인됨)",
    reach: lead1,
    legal: [
      { kind: "cancelled", on: 1, by: ["holder"], after: state("submitted", 1, null, null) },
      { kind: "approved", on: 2, by: ["holder"], after: state("approved", 3, "lead", "officer") },
      { kind: "rejected", on: 2, by: ["holder", "admin"], after: state("rejected", null, "lead", null) },
    ],
  },
  {
    name: "승인됨, 지급 차례",
    reach: all,
    legal: [
      { kind: "cancelled", on: 2, by: ["holder"], after: state("submitted", 2, "lead", null) },
      { kind: "sent_back", on: 3, by: ["holder", "admin"], after: state("rejected", null, "lead", "officer") },
    ],
  },
  {
    name: "지급됨",
    reach: async (e) => {
      await all(e);
      await e.run(u.officer, "pay");
    },
    legal: [],
  },
  {
    name: "지급 취소 뒤 승인됨",
    reach: async (e) => {
      await all(e);
      await e.run(u.officer, "pay");
      await e.run(u.officer, "cancel_payment", { reason: "x" });
    },
    legal: [
      { kind: "sent_back", on: 3, by: ["holder", "admin"], after: state("rejected", null, "lead", "officer") },
    ],
  },
  {
    name: "2단계에서 반려됨",
    reach: async (e) => {
      await lead1(e);
      await e.run(u.officer, "reject", { comment: "x" });
    },
    legal: [],
  },
  {
    name: "지급 단계에서 돌려보냄",
    reach: async (e) => {
      await all(e);
      await e.run(u.officer, "send_back", { reason: "x" });
    },
    legal: [],
  },
  { name: "회수한 초안", reach: (e) => e.run(u.member, "withdraw"), legal: [] },
];

const actorOf = (who: Who, seq: Seq) =>
  ({ holder: seq === 1 ? u.lead : u.officer, admin: u.admin, author: u.member, stranger: u.other })[who];

async function setUp(reach: (e: Draft) => Promise<unknown>) {
  u = await t.reset();
  const e = await draft(t.db, u.member, clock);
  await e.run(u.member, "submit");
  await reach(e);
  return e;
}

/** 이번 회차의 상태 칸과 기록 수. */
async function observe(tx: Tx, expenseId: number) {
  const [e] = await tx.select().from(expenses).where(eq(expenses.id, expenseId));
  const steps = await tx
    .select()
    .from(approvalSteps)
    .where(eq(approvalSteps.expenseId, expenseId))
    .orderBy(asc(approvalSteps.round), asc(approvalSteps.seq));
  const name = (id: number | null) =>
    id === null ? null : id === u.lead.id ? "lead" : id === u.officer.id ? "officer" : "?";
  return {
    state: {
      status: e!.status,
      currentSeq: e!.currentSeq,
      approvedBy: steps.filter((s) => s.round === e!.round).map((s) => name(s.approvedBy)),
    },
    events: await tx.$count(approvalEvents),
    steps,
  };
}

const ROLLBACK = new Error("rollback");

/** 한 칸을 시험하고 되돌린다. 거부되면 refusal 에 오류가 남고 상태는 그대로여야 한다. */
async function attempt(expenseId: number, write: (tx: Tx, steps: { id: number }[]) => Promise<unknown>) {
  const before = await t.db.transaction((tx) => observe(tx, expenseId));
  let after = before;
  let refusal: unknown;
  await t.db
    .transaction(async (tx) => {
      await write(tx, before.steps);
      after = await observe(tx, expenseId);
      throw ROLLBACK;
    })
    .catch((error: unknown) => {
      if (error !== ROLLBACK) refusal = error;
    });
  return { before, after, refusal };
}

describe.each(SITUATIONS)("$name", ({ reach, legal }) => {
  let e: Draft;
  beforeAll(async () => {
    e = await setUp(reach);
  });
  const find = (kind: Kind, who: Who, on?: Seq) =>
    legal.find((l) => l.kind === kind && l.by.includes(who) && (on === undefined || l.on === on));

  it("직접 SQL", async () => {
    const wrong: string[] = [];
    for (const on of [1, 2, 3] as const)
      for (const kind of KINDS)
        for (const who of WHO) {
          const got = await attempt(e.id, (tx, steps) =>
            tx.insert(approvalEvents).values({
              stepId: steps[on - 1]!.id,
              kind,
              actorId: actorOf(who, on).id,
              comment: "x",
              at: clock.now(),
            }),
          );
          const want = find(kind, who, on);
          const cell = `${kind} ${on}단계 ${who}`;
          if (want) {
            if (got.refusal) wrong.push(`${cell}: 거부됨`);
            else if (JSON.stringify(got.after.state) !== JSON.stringify(want.after))
              wrong.push(`${cell}: ${JSON.stringify(got.after.state)}`);
          } else if (!got.refusal) wrong.push(`${cell}: 받아들임`);
          else expect(got.refusal).toHaveProperty("cause.message", expect.stringMatching(/step/));
        }
    expect(wrong).toEqual([]);
  });

  it("앱", async () => {
    const wrong: string[] = [];
    for (const kind of KINDS)
      for (const who of WHO) {
        // 앱은 단계를 고르지 않는다. 그 종류를 받는 단계가 있으면 그 담당자가 holder 다.
        const want = find(kind, who);
        const on = legal.find((l) => l.kind === kind)?.on ?? 1;
        const got = await attempt(e.id, (tx) =>
          transition(tx, e.id, ACTION[kind], actorOf(who, on), clock, {
            version: e.version,
            comment: "x",
            reason: "x",
          }),
        );
        const cell = `${kind} ${who}`;
        if (want) {
          if (got.refusal) wrong.push(`${cell}: 거부됨 ${String(got.refusal)}`);
          else if (JSON.stringify(got.after.state) !== JSON.stringify(want.after))
            wrong.push(`${cell}: ${JSON.stringify(got.after.state)}`);
          else if (got.after.events !== got.before.events + 1) wrong.push(`${cell}: 기록 수`);
        } else if (!(got.refusal instanceof AppError)) wrong.push(`${cell}: ${String(got.refusal)}`);
      }
    expect(wrong).toEqual([]);
  });
});

it("지난 회차의 단계에는 기록을 남기지 못한다", async () => {
  const e = await setUp(async (x) => {
    await x.run(u.lead, "reject", { comment: "x" });
    await x.run(u.member, "submit");
  });
  for (const kind of ["approved", "rejected"] as const) {
    const got = await attempt(e.id, (tx, steps) =>
      tx.insert(approvalEvents).values({ stepId: steps[0]!.id, kind, actorId: u.lead.id, at: clock.now() }),
    );
    expect(got.refusal).toHaveProperty("cause.message", expect.stringContaining("only the step actor"));
  }
});
