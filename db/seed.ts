/** 개발용 데모 데이터: 처음 설치 틀 위에 사람 몇과 지출 몇 건. 빈 DB 에만 들어간다. */
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { loadActor } from "../src/flow/access";
import { adminWrite, type AdminChange } from "../src/flow/admin";
import { installUnchecked } from "../src/flow/admin-setup";
import { payPreview } from "../src/flow/pay";
import { createExpense, transition, type TransitionInput } from "../src/flow/transition";
import type { Action } from "../src/flow/machine";
import { won } from "../src/money/types";
import { systemClock, todayKst, type Clock } from "../src/time";
import { connect, type Db } from "./client";
import { expenseCategories, roles, settings, taxKinds, teams, userRoles, users } from "./schema";

async function people(db: Db) {
  return db.transaction(async (tx) => {
    const company = { companyName: "예시 회사", teamName: "경영", adminName: "대표" };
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

/** 초안·결재 중·지급까지 끝난 것, 한 건씩. */
async function expenses(db: Db, ids: Awaited<ReturnType<typeof people>>, clock: Clock) {
  const [kind] = await db.select().from(taxKinds).where(eq(taxKinds.name, "사업소득 3.3%"));
  const [category] = await db.select().from(expenseCategories).limit(1);
  const author = await loadActor(db, ids.authorId);
  const data = {
    title: "강의료",
    payeeName: "홍길동",
    payeeBank: "국민은행",
    payeeAccountNo: "000000000000",
    payeeAccountHolder: "홍길동",
    supplyKrw: won(300_000),
    taxKindId: kind!.id,
    categoryId: category!.id,
    recipientCount: 1,
    evidenceDate: todayKst(clock),
  };
  const make = () => db.transaction((tx) => createExpense(tx, author, clock, data));
  const run = async (
    e: { id: number; version: number },
    userId: number,
    action: Action,
    input: Omit<TransitionInput, "version"> = {},
  ) => {
    const actor = await loadActor(db, userId);
    return db.transaction((tx) =>
      transition(tx, e.id, action, actor, clock, { ...input, version: e.version }),
    );
  };

  await make();
  await run(await make(), ids.authorId, "submit");
  const sent = await run(await make(), ids.authorId, "submit");
  const approved = await run(sent, ids.adminId, "approve");
  // 지급은 화면처럼 미리보기에서 본 값으로.
  const clerk = await loadActor(db, ids.clerkId);
  const payDate = todayKst(clock);
  const [seen] = await db.transaction((tx) =>
    payPreview(tx, clerk, clock, { expenseIds: [approved.id], payDate }),
  );
  if (!seen?.ok) throw new Error(`시드 지급 미리보기 실패: ${seen?.code}`);
  await run(approved, ids.clerkId, "pay", { payDate, expected: seen.expected });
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
  const roleRows = await db.select().from(roles);
  const roleId = (name: string) => roleRows.find((r) => r.name === name)!.id;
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL 이 없습니다");
  const { db, sql } = connect(url);
  await seed(db);
  await sql.end();
}
