/** 지출 흐름이 능력·결재 순서·회차 위에서 도는가. */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  approvalSteps,
  evidenceFiles,
  expenseCategories,
  expenseRoundFiles,
  expenseRounds,
  payments,
  roles,
  roleCapabilities,
  taxKinds,
  userRoles,
  users,
} from "../../db/schema";
import { loadActor } from "../../src/flow/access";
import { attachEvidence, commit } from "../../src/flow/evidence";
import { getExpense, listExpenses, listInbox, payQueue, revealAccount } from "../../src/flow/queries";
import { parseTaxParams } from "../../src/flow/tax-params";
import { createExpense, transition } from "../../src/flow/transition";
import { computeTax, type TaxRule } from "../../src/money/tax";
import { won } from "../../src/money/types";
import {
  deactivate,
  dropCapability,
  insertSubmitted,
  setSelfHandling,
  unassign,
} from "../helpers/admin";
import { buildCompany, type Ids } from "../helpers/build-company";
import { fixedClock } from "../helpers/clock";
import type { CompanyKey } from "../helpers/companies";
import { DATABASE_URL, openTestDb } from "../helpers/db";
import { samples } from "../helpers/files";
import { approveAll, draft, sample } from "../helpers/flow";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined),
    set: (name: string, value: string) => jar.set(name, value),
  }),
}));

const clock = fixedClock("2026-12-24T03:00:00Z");
type Inputs = { method: TaxRule; params: unknown; supply: number; recipients: number };

let t: Awaited<ReturnType<typeof openTestDb>>;
let ids: Ids;
let dir: string;

beforeAll(async () => {
  vi.stubEnv("DATABASE_URL", DATABASE_URL);
  t = await openTestDb();
  dir = await mkdtemp(join(tmpdir(), "erp-bridge-"));
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
  await t.sql.end();
});
beforeEach(async () => {
  await t.clear();
  jar.clear();
  vi.stubEnv("DEV_LOGIN", "1");
  vi.stubEnv("NODE_ENV", "test");
  vi.stubEnv("EVIDENCE_STORE", "local");
  vi.stubEnv("EVIDENCE_DIR", dir);
});

const build = async (key: CompanyKey) => {
  ids = await buildCompany(t.db, key);
};
const actor = (name: string) => loadActor(t.db, ids.user(name));
const data = { ...sample, supplyKrw: sample.supplyKrw };

async function submitted(author: string) {
  const who = await actor(author);
  const e = await draft(t.db, who, clock, data);
  await e.run(who, "submit");
  return e;
}
const detail = async (id: number, name: string) => {
  const who = await actor(name);
  return t.db.transaction((tx) => getExpense(tx, who, id));
};
const reveal = async (id: number, name: string) => {
  const who = await actor(name);
  return t.db.transaction((tx) => revealAccount(tx, who, id));
};
const ownIds = async (read: typeof listInbox, name: string) => {
  const who = await actor(name);
  return t.db.transaction(async (tx) => (await read(tx, who)).map((x) => x.id));
};
const queueIds = async (name: string) => {
  const who = await actor(name);
  return t.db.transaction(async (tx) => (await payQueue(tx, who)).items.map((x) => x.id));
};
const line = async (expenseId: number) =>
  (
    await t.db
      .select()
      .from(approvalSteps)
      .where(eq(approvalSteps.expenseId, expenseId))
      .orderBy(approvalSteps.round, approvalSteps.seq)
  ).map((s) => [s.round, s.isPay, s.sourceKind, s.actorId]);

describe("제출: 회차와 결재선", () => {
  beforeEach(() => build("c3"));

  it("직원 건을 내면 결재선 K → 지급 L 이 박히고 회차에 근거가 남는다", async () => {
    const e = await submitted("직원1");
    expect(await line(e.id)).toEqual([
      [1, false, "person", ids.user("K")],
      [1, true, "role", ids.user("L")],
    ]);
    const [round] = await t.db.select().from(expenseRounds);
    expect(round).toMatchObject({
      expenseId: e.id,
      round: 1,
      submittedAt: clock.now(),
      supplyKrw: 1_000_000,
      taxKindId: sample.taxKindId,
      categoryId: 1,
      categoryName: "일반",
      vatDeductibility: "undetermined",
      teamId: ids.team("전체"),
      teamName: "전체",
      selfHandling: false,
      withholding: 33_000,
      payable: 967_000,
      routeSnapshot: { name: "기본", version: 1 },
      taxInputs: { supply: 1_000_000, method: "withholding", validFrom: "2000-01-01" },
    });
  });

  it("회차·지급의 tax_inputs 만으로 다시 셈하면 저장값과 같다", async () => {
    const e = await submitted("직원1");
    await approveAll(t.db, e);
    await e.run(await actor("L"), "pay");
    const stored = [
      ...(await t.db.select().from(expenseRounds)),
      ...(await t.db.select().from(payments)),
    ];
    expect(stored).toHaveLength(2);
    for (const row of stored) {
      const { method, params, supply, recipients } = row.taxInputs as Inputs;
      expect(row).toMatchObject(
        computeTax({ supply: won(supply), recipients }, parseTaxParams(method, params)),
      );
    }
  });

  it("고쳐 다시 내면 새 회차가 생기고 지난 회차는 그대로다", async () => {
    const e = await submitted("직원1");
    const [author, k] = [await actor("직원1"), await actor("K")];
    await e.run(k, "reject", { comment: "다시" });
    await e.run(author, "edit", { data: { ...data, title: "고침" } });
    await e.run(author, "submit");
    const rounds = await t.db.select().from(expenseRounds).orderBy(expenseRounds.round);
    expect(rounds.map((r) => [r.round, r.title])).toEqual([
      [1, "강의료"],
      [2, "고침"],
    ]);
  });

  it("다른 사람이 같은 역할을 얻어도 박힌 담당자는 안 바뀐다", async () => {
    const e = await submitted("직원1");
    await t.db
      .insert(userRoles)
      .values({ userId: ids.user("직원2"), roleId: ids.role("경리") });
    await approveAll(t.db, e);
    expect(await queueIds("L")).toEqual([e.id]);
    expect(await queueIds("직원2")).toEqual([]);
  });

  it("담당자가 역할을 잃으면 STEP_NOT_QUALIFIED, 지급 목록에서도 빠진다", async () => {
    const e = await submitted("직원1");
    await approveAll(t.db, e);
    await unassign(t.db, ids.user("L"), ids.role("경리"));
    const l = await actor("L");
    await expect(e.run(l, "pay")).rejects.toMatchObject({ code: "STEP_NOT_QUALIFIED" });
    expect(await queueIds("L")).toEqual([]);
  });

  it("결재함은 지금 차례의 자격 있는 담당자에게만 보인다", async () => {
    const e = await submitted("직원1");
    expect(await ownIds(listInbox, "K")).toEqual([e.id]);
    expect(await ownIds(listInbox, "L")).toEqual([]);
  });

  it("반려 뒤에는 지난 지급 담당자가 계좌 전체를 못 본다", async () => {
    await dropCapability(t.db, ids.role("경리"), "expense.view_account");
    const e = await submitted("직원1");
    const k = await actor("K");
    await approveAll(t.db, e);
    expect(await reveal(e.id, "L")).toMatchObject({ accountNo: sample.payeeAccountNo });
    await e.run(k, "cancel_approval");
    await expect(reveal(e.id, "L")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await e.run(k, "reject", { comment: "아니에요" });
    await expect(reveal(e.id, "L")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await detail(e.id, "L")).actions).not.toContain("view_account");
  });

  it("expense.manage 만으로는 계좌 전체를 못 본다", async () => {
    const [role] = await t.db.insert(roles).values({ name: "정리" }).returning();
    await t.db
      .insert(roleCapabilities)
      .values({ roleId: role!.id, capability: "expense.manage" });
    await t.db.insert(userRoles).values({ userId: ids.user("직원2"), roleId: role!.id });
    const e = await submitted("직원1");
    expect((await detail(e.id, "직원2")).payeeAccountNo).toBe("***4821");
    await expect(reveal(e.id, "직원2")).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it("지금 expense.create 가 없으면 만들지도 내지도 못한다", async () => {
    const who = await actor("직원1");
    const e = await draft(t.db, who, clock, data);
    await unassign(t.db, who.id, ids.role("직원"));
    await expect(e.run(who, "submit")).rejects.toMatchObject({ code: "FORBIDDEN" });
    await expect(
      t.db.transaction((tx) => createExpense(tx, who, clock, data)),
    ).rejects.toMatchObject({ code: "FORBIDDEN" });
  });

  it.each([
    ["보관한 세금 종류", () => t.db.update(taxKinds).set({ archivedAt: clock.now() }), "taxKindId"],
    ["비활성 비목", () => t.db.update(expenseCategories).set({ active: false }), "categoryId"],
  ])("%s 는 새로 고를 수 없다", async (_name, off, field) => {
    const who = await actor("직원1");
    const e = await draft(t.db, who, clock, data);
    await off();
    const refused = { code: "INVALID_INPUT", field };
    await expect(e.run(who, "submit")).rejects.toMatchObject(refused);
    await expect(e.run(who, "edit", { data })).rejects.toMatchObject(refused);
    await expect(
      t.db.transaction((tx) => createExpense(tx, who, clock, data)),
    ).rejects.toMatchObject(refused);
  });

  it("맡을 사람이 없으면 NO_APPROVER 에 이유·순서 이름·단계 번호", async () => {
    await deactivate(t.db, ids.user("K"));
    await expect(submitted("직원1")).rejects.toMatchObject({
      code: "NO_APPROVER",
      field: "PERSON_INACTIVE:기본:1",
    });
  });
});

describe("회차별 증빙", () => {
  beforeEach(() => build("c3"));
  const pdf = samples.allowed["application/pdf"];
  const file = () => new File([pdf as BlobPart], "a.pdf");

  async function withFile() {
    const who = await actor("직원1");
    const e = await draft(t.db, who, clock, data);
    const attach = (version: number) =>
      attachEvidence(t.db, who, clock, {
        expenseId: e.id,
        version,
        file: file(),
        slot: "receipt",
      });
    const detach = async (version: number, fileId: number) =>
      commit(t.db, (tx) => transition(tx, e.id, "detach", who, clock, { version, fileId }));
    return { who, e, attach, detach };
  }
  const run = (id: number, name: "submit" | "reject", version: number, by: string) =>
    actor(by).then((who) =>
      t.db.transaction((tx) =>
        transition(tx, id, name, who, clock, { version, comment: "다시" }),
      ),
    );

  it("낸 적 있는 파일은 빼도 지우지 않고 다음 회차에서만 뺀다", async () => {
    const { e, attach, detach } = await withFile();
    let { version } = await attach(e.version);
    const [row] = await t.db.select().from(evidenceFiles);
    ({ version } = await run(e.id, "submit", version, "직원1"));
    ({ version } = await run(e.id, "reject", version, "K"));
    ({ version } = await detach(version, row!.id));
    expect(await t.db.select().from(evidenceFiles)).toMatchObject([{ inNextRound: false }]);
    await expect(detach(version, row!.id)).rejects.toMatchObject({ code: "NOT_FOUND" });
    await run(e.id, "submit", version, "직원1");
    expect(await t.db.select().from(expenseRoundFiles)).toEqual([
      { expenseId: e.id, round: 1, fileId: row!.id },
    ]);
  });

  it("10개 한도는 다음 회차에 들어갈 파일로 센다", async () => {
    const { e, attach, detach } = await withFile();
    let { version } = e;
    for (let i = 0; i < 10; i++) ({ version } = await attach(version));
    ({ version } = await run(e.id, "submit", version, "직원1"));
    ({ version } = await run(e.id, "reject", version, "K"));
    await expect(attach(version)).rejects.toMatchObject({ field: "file" });
    const [first] = await t.db.select().from(evidenceFiles).orderBy(evidenceFiles.id);
    ({ version } = await detach(version, first!.id));
    await attach(version);
  });
});

describe("본인 처리", () => {
  beforeEach(async () => {
    await build("c4");
    await setSelfHandling(t.db, true);
  });

  it("스위치를 켜면 Z 가 본인 승인·본인 지급까지 끝낸다", async () => {
    const e = await submitted("Z");
    const z = await actor("Z");
    await e.run(z, "approve");
    await e.run(z, "pay");
    expect(await line(e.id)).toEqual([
      [1, false, "self", z.id],
      [1, true, "self", z.id],
    ]);
    expect((await detail(e.id, "Z")).status).toBe("paid");
  });

  it("스위치를 끄면 남은 본인 처리 단계가 막힌다", async () => {
    const e = await submitted("Z");
    await setSelfHandling(t.db, false);
    const z = await actor("Z");
    await expect(e.run(z, "approve")).rejects.toMatchObject({ code: "STEP_NOT_QUALIFIED" });
    expect(await ownIds(listInbox, "Z")).toEqual([]);
  });

  it("맡을 사람이 생기면 본인 처리 단계가 막힌다", async () => {
    const e = await submitted("Z");
    const [w] = await t.db
      .insert(users)
      .values({ name: "W", teamId: ids.team("전체") })
      .returning();
    await t.db.insert(userRoles).values({ userId: w!.id, roleId: ids.role("경영관리") });
    await expect(e.run(await actor("Z"), "approve")).rejects.toMatchObject({
      code: "STEP_NOT_QUALIFIED",
    });
  });
});

describe("DB 불변식", () => {
  const at = clock.now();
  const own = (source: "self" | "person", selfHandling: boolean) =>
    insertSubmitted(t.db, {
      authorId: ids.user("Z"),
      teamId: ids.team("전체"),
      at,
      selfHandling,
      steps: [{ actorId: ids.user("Z"), source }],
    });
  // 커밋 때 거는 검사는 드라이버 오류가 그대로, 넣을 때 거는 검사는 cause 에 담겨 온다.
  const atCommit = (message: string) => ({ message: expect.stringContaining(message) });
  const onInsert = (message: string) => ({ cause: atCommit(message) });

  it.each([
    ["self", false],
    ["person", true],
  ] as const)("작성자 승인 단계(%s, 스위치 %s)는 커밋 실패", async (source, on) => {
    await build("c4");
    await expect(own(source, on)).rejects.toMatchObject(atCommit("self approval"));
  });

  it("승인 단계 없는 회차는 커밋 실패", async () => {
    await build("c3");
    await expect(
      insertSubmitted(t.db, {
        authorId: ids.user("직원1"),
        teamId: ids.team("전체"),
        at,
        steps: [{ actorId: ids.user("L"), source: "role", isPay: true }],
      }),
    ).rejects.toMatchObject(atCommit("approval step"));
  });

  it("지급 단계 담당 아닌 사람·승인 기록 없는 지급은 실패", async () => {
    await build("c3");
    const e = await submitted("직원1");
    const row = (paidBy: number) => ({
      expenseId: e.id,
      round: 1,
      vat: 0,
      withholding: 0,
      companyBorne: 0,
      payable: 1,
      taxInputs: {},
      formula: "-",
      payDate: "2026-12-24",
      paidAt: at,
      paidBy,
    });
    await expect(t.db.insert(payments).values(row(ids.user("L")))).rejects.toMatchObject(
      onInsert("cannot pay"),
    );
    await expect(t.db.insert(payments).values(row(ids.user("K")))).rejects.toMatchObject(
      onInsert("cannot pay"),
    );
  });
});

describe("로그인", () => {
  beforeEach(() => build("c3"));
  const load = () => import("../../src/flow/action");
  const unauthenticated = { code: "UNAUTHENTICATED" };

  it("비활성으로 바뀐 사람은 쿠키가 있어도 아무것도 못 한다", async () => {
    const a = await load();
    const who = await actor("직원1");
    const e = await draft(t.db, who, clock, data);
    const attached = await attachEvidence(t.db, who, clock, {
      expenseId: e.id,
      version: e.version,
      file: new File([samples.allowed["application/pdf"] as BlobPart], "a.pdf"),
      slot: "receipt",
    });
    const [row] = await t.db.select().from(evidenceFiles);
    await a.devLoginAction({ userId: who.id });
    await deactivate(t.db, who.id);

    const ref = { expenseId: e.id, version: attached.version };
    const expected = {
      round: 1,
      payDate: "2026-12-24",
      taxKindId: 1,
      validFrom: "2026-01-01",
      vat: 0,
      withholding: 0,
      companyBorne: 0,
      payable: 0,
    };
    for (const done of [
      a.devLoginAction({ userId: who.id }),
      a.createExpenseAction(sample),
      a.submitAction(ref),
      a.revealAccountAction({ expenseId: e.id }),
      a.downloadEvidenceAction({ id: row!.id }),
      a.payManyAction({ items: [{ ...ref, expected }], payDate: "2026-12-24" }),
    ]) {
      expect(await done).toMatchObject(unauthenticated);
    }
    // 로그인 때 읽은 Actor 를 들고 있어도 조회·행동이 다시 확인한다.
    await expect(
      t.db.transaction((tx) => getExpense(tx, who, e.id)),
    ).rejects.toMatchObject(unauthenticated);
    for (const read of [listExpenses, listInbox, payQueue]) {
      await expect(t.db.transaction<unknown>((tx) => read(tx, who))).rejects.toMatchObject(
        unauthenticated,
      );
    }
  });

  it("NODE_ENV=production 이면 DEV_LOGIN=1 이어도 UNAUTHENTICATED", async () => {
    const a = await load();
    const userId = ids.user("직원1");
    jar.set("dev_user_id", String(userId));
    vi.stubEnv("NODE_ENV", "production");
    expect(await a.devLoginAction({ userId })).toMatchObject(unauthenticated);
    expect(await a.createExpenseAction(sample)).toMatchObject(unauthenticated);
  });
});
