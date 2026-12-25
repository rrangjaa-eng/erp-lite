/** 개발용 데모 데이터: 처음 설치 틀 위에 사람 몇과 지출 몇 건. 빈 DB 에만 들어간다. */
import { fileURLToPath } from "node:url";
import { eq } from "drizzle-orm";
import { loadActor } from "../src/flow/access";
import { installUnchecked } from "../src/flow/admin-setup";
import { createExpense, transition, type TransitionInput } from "../src/flow/transition";
import type { Action } from "../src/flow/machine";
import { won } from "../src/money/types";
import { systemClock, todayKst, type Clock } from "../src/time";
import { connect, type Db } from "./client";
import { expenseCategories, taxKinds, teams, userRoles, users } from "./schema";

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
    return { adminId, authorId: made[0]!.id, clerkId: clerk.id };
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
  await run(approved, ids.clerkId, "pay", { payDate: todayKst(clock) });
}

export async function seed(db: Db) {
  const ids = await people(db);
  await expenses(db, ids, systemClock);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL 이 없습니다");
  const { db, sql } = connect(url);
  await seed(db);
  await sql.end();
}
