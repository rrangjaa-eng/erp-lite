/** 개발용 데모 데이터: 처음 설치 틀 위에 사람 몇과 지출 몇 건. 빈 DB 에만 들어간다. */
import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { loadActor } from "../src/flow/access";
import { adminWrite, type AdminChange } from "../src/flow/admin";
import { addExpenseRoute, installUnchecked } from "../src/flow/admin-setup";
import { payPreview } from "../src/flow/pay";
import { createExpense, transition, type TransitionInput } from "../src/flow/transition";
import type { Action } from "../src/flow/machine";
import { won } from "../src/money/types";
import { daysAgo, systemClock, todayKst, type Clock } from "../src/time";
import { connect, type Db, type Tx } from "./client";
import {
  expenseCategories,
  roles,
  routeTeams,
  settings,
  taxKinds,
  teams,
  userRoles,
  users,
} from "./schema";

async function people(db: Db) {
  return db.transaction(async (tx) => {
    const company = {
      companyName: "예시 회사",
      teamName: "경영",
      adminName: "대표",
      adminLogin: "admin",
      // 저장소에 적힌 비밀번호를 두지 않는다. 개발에서는 개발 로그인으로 들어가 정한다.
      adminPassword: randomBytes(24).toString("base64url"),
    };
    const { adminId, teamId, roleId } = await installUnchecked(tx, company, systemClock);
    const [design] = await tx
      .insert(teams)
      .values({ name: "디자인", leadUserId: adminId })
      .returning();
    const made = await tx
      .insert(users)
      .values([
        { name: "디자이너1", teamId: design!.id },
        { name: "디자이너2", teamId: design!.id },
        { name: "디자이너3", teamId: design!.id },
        { name: "경리", teamId },
      ])
      .returning();
    const staff = roleId("직원");
    const clerk = made.at(-1)!;
    await tx
      .insert(userRoles)
      .values([
        ...made.map((u) => ({ userId: u.id, roleId: staff })),
        { userId: clerk.id, roleId: roleId("경영관리") },
      ]);
    return { adminId, teamId, designId: design!.id, authorId: made[0]!.id, clerkId: clerk.id };
  });
}

/** 이름으로 역할 id 를 찾는다. */
async function roleIds(db: Db | Tx) {
  const rows = await db.select().from(roles);
  return (name: string) => rows.find((r) => r.name === name)!.id;
}

/** 데모 지출이 쓰는 비목. */
async function firstCategory(db: Db) {
  const [category] = await db.select().from(expenseCategories).limit(1);
  return category!.id;
}

type Ref = { id: number; version: number };

/** 화면의 행동과 같은 길: 그 사람으로 전환하고, 지급은 미리보기에서 본 값으로. */
function actions(db: Db, clock: Clock) {
  const run = async (
    e: Ref,
    userId: number,
    action: Action,
    input: Omit<TransitionInput, "version"> = {},
  ) => {
    const actor = await loadActor(db, userId);
    return db.transaction((tx) =>
      transition(tx, e.id, action, actor, clock, { ...input, version: e.version }),
    );
  };
  const pay = async (e: Ref, clerkId: number) => {
    const clerk = await loadActor(db, clerkId);
    const payDate = todayKst(clock);
    const [seen] = await db.transaction((tx) =>
      payPreview(tx, clerk, clock, { expenseIds: [e.id], payDate }),
    );
    if (!seen?.ok) throw new Error(`시드 지급 미리보기 실패: ${seen?.code}`);
    return run(e, clerkId, "pay", { payDate, expected: seen.expected });
  };
  return { run, pay };
}

/** 초안·결재 중·지급까지 끝난 것, 한 건씩. */
async function expenses(db: Db, ids: Awaited<ReturnType<typeof people>>, clock: Clock) {
  const [kind] = await db.select().from(taxKinds).where(eq(taxKinds.name, "사업소득 3.3%"));
  const categoryId = await firstCategory(db);
  const author = await loadActor(db, ids.authorId);
  const data = {
    title: "강의료",
    payeeName: "홍길동",
    payeeBank: "국민은행",
    payeeAccountNo: "000000000000",
    payeeAccountHolder: "홍길동",
    supplyKrw: won(300_000),
    taxKindId: kind!.id,
    categoryId,
    recipientCount: 1,
    evidenceDate: todayKst(clock),
  };
  const make = () => db.transaction((tx) => createExpense(tx, author, clock, data));
  const { run, pay } = actions(db, clock);

  await make();
  await run(await make(), ids.authorId, "submit");
  const sent = await run(await make(), ids.authorId, "submit");
  const approved = await run(sent, ids.adminId, "approve");
  await pay(approved, ids.clerkId);
}

/**
 * 「결재가 막힌 곳」에 보여 줄 것: 켠 스위치, 팀장 없는 팀, 팀장이 바뀌어 멈춘 건, 승인 대기 요청.
 * 모두 화면과 같은 관리자 쓰기 길로 만든다.
 */
async function blocked(db: Db, ids: Awaited<ReturnType<typeof people>>, clock: Clock) {
  const write = async (userId: number, change: AdminChange) =>
    adminWrite(db, await loadActor(db, userId), change, clock);
  const [rule] = await db.select().from(settings).where(eq(settings.key, "self_handling"));
  await write(ids.adminId, {
    kind: "company",
    key: "self_handling",
    version: rule!.version,
    value: { enabled: true },
  });

  const [sales] = await db.insert(teams).values({ name: "영업" }).returning();
  const roleId = await roleIds(db);
  await db.insert(users).values({ name: "영업1", teamId: sales!.id });
  const [second] = await db
    .insert(users)
    .values({ name: "부대표", teamId: ids.teamId })
    .returning();
  const [member] = await db.select().from(users).where(eq(users.name, "영업1"));
  await db.insert(userRoles).values([
    { userId: member!.id, roleId: roleId("직원") },
    { userId: second!.id, roleId: roleId("관리자") },
  ]);

  // 결재 중인 디자인팀 건이 있는 채로 팀장을 바꾸면 옛 팀장 차례에서 멈춘다.
  const [design] = await db.select().from(teams).where(eq(teams.id, ids.designId));
  const [newLead] = await db.select().from(users).where(eq(users.name, "디자이너3"));
  await write(ids.adminId, {
    kind: "team",
    op: "update",
    id: design!.id,
    version: design!.version,
    leadUserId: newLead!.id,
  });
  // 자기를 팀장으로: 두 사람 규칙이라 다른 관리자의 승인을 기다린다.
  await write(second!.id, {
    kind: "team",
    op: "update",
    id: sales!.id,
    version: sales!.version,
    leadUserId: second!.id,
  });
}

export async function seed(db: Db) {
  const ids = await people(db);
  await expenses(db, ids, systemClock);
  await blocked(db, ids, systemClock);
}

type DemoItem = {
  title: string;
  payee: string;
  kind: string;
  supply: number;
  daysAgo: number;
  people?: number;
  /** 어디까지 왔나 */
  to: "back" | "atLead" | "atOfficer" | "ready" | "done";
};

/** 「내 지출결의」 데모: 만든 순서의 거꾸로가 목록 순서다. */
const DEMO: readonly DemoItem[] = [
  { title: "워크숍 대관료", payee: "푸른연수원", kind: "세금 없음", supply: 2_500_000, daysAgo: 18, to: "done" },
  { title: "회의 다과", payee: "동네빵집", kind: "세금 없음", supply: 491_500, daysAgo: 16, to: "done" },
  { title: "사무용품", payee: "문구랜드", kind: "부가세 10%", supply: 93_500, daysAgo: 5, to: "back" },
  { title: "택배비", payee: "한빛택배", kind: "부가세 10%", supply: 41_800, daysAgo: 13, to: "ready" },
  { title: "현수막 제작", payee: "배너114", kind: "부가세 10%", supply: 185_000, daysAgo: 10, to: "ready" },
  { title: "포장재 구입", payee: "박스나라", kind: "부가세 10%", supply: 268_400, daysAgo: 15, to: "ready" },
  { title: "행사 물품 구입", payee: "하늘상사", kind: "부가세 10%", supply: 1_000_000, daysAgo: 2, to: "atLead" },
  { title: "설문 참여 사례", payee: "참여자 40명", kind: "회사 대납 22%", supply: 1_600_000, daysAgo: 6, people: 40, to: "atOfficer" },
  { title: "디자인 외주 1차", payee: "한결(프리랜서)", kind: "사업소득 3.3%", supply: 2_200_000, daysAgo: 4, to: "atLead" },
];

/** 지어낸 이름의 직원 한 사람과 그 사람의 지출. 기획팀만 「팀장 → 경영관리 → 지급」이다. */
export async function demo(db: Db) {
  const { authorId, leadId, clerkId } = await db.transaction(async (tx) => {
    const roleId = await roleIds(tx);
    const [team] = await tx.insert(teams).values({ name: "기획" }).returning();
    const [lead, author] = await tx
      .insert(users)
      .values([
        { name: "최민아", teamId: team!.id },
        { name: "서민재", teamId: team!.id },
      ])
      .returning();
    await tx.insert(userRoles).values(
      [lead!, author!].map((u) => ({ userId: u.id, roleId: roleId("직원") })),
    );
    await tx.update(teams).set({ leadUserId: lead!.id }).where(eq(teams.id, team!.id));
    const officer = { assigneeKind: "role" as const, roleId: roleId("경영관리") };
    const routeId = await addExpenseRoute(tx, { name: "기획팀", priority: 1 }, [
      { isPay: false, assigneeKind: "team_lead" },
      { isPay: false, ...officer },
      { isPay: true, ...officer },
    ]);
    await tx.insert(routeTeams).values({ routeId, targetId: team!.id });
    const [clerk] = await tx.select().from(users).where(eq(users.name, "경리"));
    return { authorId: author!.id, leadId: lead!.id, clerkId: clerk!.id };
  });

  const kinds = await db.select().from(taxKinds);
  const categoryId = await firstCategory(db);
  const author = await loadActor(db, authorId);
  for (const item of DEMO) {
    const clock = daysAgo(systemClock, item.daysAgo);
    const { run, pay } = actions(db, clock);
    const made = await db.transaction((tx) =>
      createExpense(tx, author, clock, {
        title: item.title,
        payeeName: item.payee,
        payeeBank: "국민은행",
        payeeAccountNo: "000000000000",
        payeeAccountHolder: item.payee,
        supplyKrw: won(item.supply),
        taxKindId: kinds.find((k) => k.name === item.kind)!.id,
        categoryId,
        recipientCount: item.people === undefined ? 1 : item.people,
        evidenceDate: todayKst(clock),
      }),
    );
    let e = await run(made, authorId, "submit");
    if (item.to === "back") {
      await run(e, leadId, "reject", { comment: "영수증 사진이 흐려 금액을 확인할 수 없어요" });
    }
    if (item.to === "atLead" || item.to === "back") continue;
    e = await run(e, leadId, "approve");
    if (item.to === "atOfficer") continue;
    e = await run(e, clerkId, "approve");
    if (item.to === "done") await pay(e, clerkId);
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL 이 없습니다");
  const { db, sql } = connect(url);
  await seed(db);
  await demo(db);
  await sql.end();
}
