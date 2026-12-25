/** 설정 §10 증명표: 가상 회사 4곳의 모든 줄을 실제 내기 → 승인 → 지급으로 끝까지. */
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { approvalEvents, approvalSteps, expenseRounds, payments } from "../../db/schema";
import { loadActor } from "../../src/flow/access";
import { blockedList } from "../../src/flow/blocked";
import { adminWrite, type AdminChange } from "../../src/flow/admin";
import { decideRequest } from "../../src/flow/admin-requests";
import { won } from "../../src/money/types";
import { deactivate, setSelfHandling, unassign } from "../helpers/admin";
import { buildCompany, type Ids } from "../helpers/build-company";
import { fixedClock } from "../helpers/clock";
import type { CompanyKey } from "../helpers/companies";
import { openTestDb } from "../helpers/db";
import { approveAll, draft, KIND, sample } from "../helpers/flow";

const clock = fixedClock("2026-12-24T03:00:00Z");

let t: Awaited<ReturnType<typeof openTestDb>>;
let ids: Ids;

beforeAll(async () => {
  t = await openTestDb();
});
afterAll(() => t.sql.end());
beforeEach(() => t.clear());

const build = async (key: CompanyKey) => {
  ids = await buildCompany(t.db, key);
};
const actor = (name: string) => loadActor(t.db, ids.user(name));
const nameOf = (userId: number, names: readonly string[]) =>
  names.find((name) => ids.user(name) === userId);

type Row = {
  author: string;
  supply: number;
  kind: number;
  route: string;
  approve: string[];
  pay: string;
};

async function submit({ author, supply, kind }: Pick<Row, "author" | "supply" | "kind">) {
  const who = await actor(author);
  const data = { ...sample, supplyKrw: won(supply), taxKindId: kind };
  const e = await draft(t.db, who, clock, data);
  await e.run(who, "submit");
  return e;
}

/** 내고 끝까지 처리한 뒤, 고른 순서와 실제로 승인·지급한 사람을 표와 맞춰 본다. */
async function endToEnd(row: Row) {
  const e = await submit(row);
  await approveAll(t.db, e);
  await e.run(await actor(row.pay), "pay");

  const approvals = await t.db
    .select({ actorId: approvalEvents.actorId })
    .from(approvalEvents)
    .innerJoin(approvalSteps, eq(approvalSteps.id, approvalEvents.stepId))
    .where(eq(approvalSteps.expenseId, e.id))
    .orderBy(asc(approvalSteps.seq));
  const [round] = await t.db.select().from(expenseRounds).where(eq(expenseRounds.expenseId, e.id));
  const [paid] = await t.db.select().from(payments).where(eq(payments.expenseId, e.id));
  const names = [...row.approve, row.pay, row.author];
  expect({
    route: round!.routeSnapshot.name,
    approve: approvals.map((a) => nameOf(a.actorId, names)),
    pay: nameOf(paid!.paidBy, names),
  }).toEqual({ route: row.route, approve: row.approve, pay: row.pay });
}

const row = (
  author: string,
  supply: number,
  kind: number,
  approve: string[],
  pay: string,
  route = "기본",
): Row => ({ author, supply, kind, approve, pay, route });

const BIG = "3천만 이상";
const MID = "3백만 이상";

const TABLE: Record<CompanyKey, Row[]> = {
  c1: [
    row("B", 1_200_000, KIND.business, ["A"], "A"),
    row("A", 2_500_000, KIND.vat, ["E"], "E"),
    row("E", 30_000, KIND.none, ["A"], "A"),
  ],
  c2: [
    row("개발1팀원", 1_200_000, KIND.business, ["개발1팀장", "F"], "G"),
    row("영업2팀원", 5_000_000, KIND.vat, ["영업2팀장", "F", "P"], "G", MID),
    row("G", 40_000_000, KIND.vat, ["F", "F", "Q", "P"], "H", BIG),
    row("F", 1_200_000, KIND.none, ["Q"], "G"),
    row("F", 5_000_000, KIND.none, ["P"], "G", MID),
    row("P", 5_000_000, KIND.none, ["F"], "G", MID),
  ],
  c3: [
    row("직원1", 300_000, KIND.none, ["K"], "L"),
    row("L", 800_000, KIND.vat, ["K"], "K"),
    row("K", 2_000_000, KIND.vat, ["L"], "L"),
  ],
  c4: [],
};

describe.each(["c1", "c2", "c3"] as const)("%s 증명표", (key) => {
  it.each(TABLE[key].map((r) => [r.author, r.supply, r] as const))(
    "%s 의 %d원",
    async (_author, _supply, r) => {
      await build(key);
      await endToEnd(r);
    },
  );
});

describe("c2 금액 경계", () => {
  it.each([
    [2_999_999, "기본"],
    [3_000_000, MID],
    [29_999_999, MID],
    [30_000_000, BIG],
  ])("공급가 %d → %s", async (supply, name) => {
    await build("c2");
    await submit({ author: "개발1팀원", supply, kind: KIND.none });
    const [round] = await t.db.select().from(expenseRounds);
    expect(round!.routeSnapshot.name).toBe(name);
  });
});

type Counter = {
  title: string;
  key: CompanyKey;
  breakIt: () => Promise<unknown>;
  refused: { code: string; field: string };
  then: Row;
};

const noBackup = { code: "NO_APPROVER", field: "NO_BACKUP:기본:" };
const COUNTER: Counter[] = [
  {
    title: "c1 경리 E 비활성 → 대표 A 본인 건",
    key: "c1",
    breakIt: () => deactivate(t.db, ids.user("E")),
    refused: noBackup,
    then: row("A", 2_500_000, KIND.vat, ["A"], "A"),
  },
  {
    title: "c2 H 비활성 → G 본인 건의 지급",
    key: "c2",
    breakIt: () => deactivate(t.db, ids.user("H")),
    refused: { code: "NO_PAYER", field: "NO_PAYER:기본:3" },
    then: row("G", 1_200_000, KIND.none, ["F", "F"], "G"),
  },
  {
    title: "c2 대체 승인자 Q 가 빠짐 → F 본인 건",
    key: "c2",
    breakIt: () => unassign(t.db, ids.user("Q"), ids.role("대체 승인")),
    refused: noBackup,
    then: row("F", 1_200_000, KIND.none, ["F"], "G"),
  },
  {
    title: "c3 경리 L 비활성 → 대표 K 본인 건",
    key: "c3",
    breakIt: () => deactivate(t.db, ids.user("L")),
    refused: noBackup,
    then: row("K", 2_000_000, KIND.vat, ["K"], "K"),
  },
  {
    title: "c4 혼자 회사",
    key: "c4",
    breakIt: async () => {},
    refused: noBackup,
    then: row("Z", 30_000, KIND.none, ["Z"], "Z"),
  },
];

describe.each(COUNTER)("반례: $title", ({ key, breakIt, refused, then }) => {
  beforeEach(async () => {
    await build(key);
    await breakIt();
  });

  it("스위치가 꺼져 있으면 낼 수 없다", async () => {
    await expect(submit(then)).rejects.toMatchObject(refused);
  });

  it("켜면 본인 처리로 끝까지 가고, 본인이 한 단계는 「본인 처리」로 남는다", async () => {
    await setSelfHandling(t.db, true);
    await endToEnd(then);
    const own = await t.db
      .select({ source: approvalSteps.sourceKind })
      .from(approvalSteps)
      .where(eq(approvalSteps.actorId, ids.user(then.author)));
    expect(own.length).toBeGreaterThan(0);
    for (const step of own) expect(step.source).toBe("self");
  });
});

describe("c4 혼자 회사: 승인 뒤 계좌가 틀린 것을 찾음", () => {
  async function approvedByZ() {
    await build("c4");
    await setSelfHandling(t.db, true);
    const e = await submit({ author: "Z", supply: 30_000, kind: KIND.none });
    await approveAll(t.db, e);
    return { e, z: await actor("Z") };
  }

  it("지급 담당인 본인이 돌려보내면 「본인 처리」로 남고, 고쳐 다시 내 지급한다", async () => {
    const { e, z } = await approvedByZ();
    await e.run(z, "send_back", { reason: "계좌가 틀렸어요" });

    const [back] = await t.db
      .select({
        actorId: approvalEvents.actorId,
        holder: approvalSteps.actorId,
        source: approvalSteps.sourceKind,
      })
      .from(approvalEvents)
      .innerJoin(approvalSteps, eq(approvalSteps.id, approvalEvents.stepId))
      .where(eq(approvalEvents.kind, "sent_back"));
    expect(back).toEqual({ actorId: z.id, holder: z.id, source: "self" });
    const list = await t.db.transaction((tx) => blockedList(tx, clock));
    expect(list.f.recentSelf).toMatchObject([{ expenseId: e.id }]);

    const fixed = { ...sample, supplyKrw: won(30_000), taxKindId: KIND.none };
    await e.run(z, "edit", { data: { ...fixed, payeeAccountNo: "99999999990000" } });
    await e.run(z, "submit");
    await approveAll(t.db, e);
    await e.run(z, "pay");
    const [paid] = await t.db.select().from(payments);
    expect(paid).toMatchObject({ round: 2, paidBy: z.id });
  });

  it("스위치를 끄면 돌려보낼 수 없다", async () => {
    const { e, z } = await approvedByZ();
    await setSelfHandling(t.db, false);
    await expect(e.run(z, "send_back", { reason: "계좌" })).rejects.toMatchObject({
      code: "STEP_NOT_QUALIFIED",
    });
  });
});

/** 관리자 쓰기의 결과와, 혼자 바꿨는지. */
const change = async (name: string, input: AdminChange) =>
  adminWrite(t.db, await actor(name), input, clock);

describe("두 사람 규칙", () => {
  it.each([
    ["인사팀장", "F"],
    ["F", "인사팀장"],
  ])("c2: %s 의 권한 증가는 %s 가 승인한다", async (me, other) => {
    await build("c2");
    const roleNames = me === "F" ? ["직원", "관리자", "재무검토"] : ["직원", "관리자"];
    const done = await change(me, {
      kind: "grant",
      userId: ids.user(me),
      version: 1,
      roleIds: [...roleNames, "재무담당"].map((name) => ids.role(name)),
    });
    expect(done.status).toBe("requested");
    if (done.status !== "requested") return;
    const decide = async (name: string) =>
      decideRequest(t.db, await actor(name), done.requestId, "approve", clock);
    await expect(decide(me)).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await decide(other)).toEqual({ status: "approved" });
    expect((await actor(me)).caps.has("pay")).toBe(true);
  });

  const alone = { status: "saved", alone: true };
  const off = (name: string): AdminChange => ({
    kind: "user",
    op: "update",
    id: ids.user(name),
    version: 1,
    active: false,
  });

  it.each([
    ["c1", "A", () => off("E")],
    ["c3", "K", () => off("L")],
    [
      "c4",
      "Z",
      (): AdminChange => ({
        kind: "company",
        key: "self_handling",
        version: 0,
        value: { enabled: true },
      }),
    ],
  ] as const)("%s: 다른 관리자가 없으면 %s 혼자 바꾸고 기록에 남는다", async (key, me, input) => {
    await build(key);
    if (key !== "c4") await setSelfHandling(t.db, true);
    expect(await change(me, input())).toMatchObject(alone);
  });
});
