import { fileURLToPath } from "node:url";
import { DEFAULT_RATES } from "../src/money/defaults";
import { connect, type Db } from "./client";
import { settings, teams, users } from "./schema";

/** 개발·시험용 데이터. 빈 DB 에만 넣는다. */
export async function seed(db: Db) {
  const [sales, ops] = await db
    .insert(teams)
    .values([{ name: "사업팀" }, { name: "경영관리팀" }])
    .returning();
  const [member, lead, officer, admin, other] = await db
    .insert(users)
    .values([
      { name: "팀원", teamId: sales!.id, role: "member" },
      { name: "팀장", teamId: sales!.id, role: "lead" },
      { name: "경영관리", teamId: ops!.id, role: "finance" },
      { name: "관리자", teamId: ops!.id, role: "admin" },
      { name: "다른 팀원", teamId: ops!.id, role: "member" },
    ])
    .returning();

  const values = {
    vat: DEFAULT_RATES.vat,
    withholding: DEFAULT_RATES.withholding,
    company_borne: DEFAULT_RATES.companyBorne,
    approval_route: ["lead", "finance"],
    allow_self_approval: false,
    finance_officer_id: officer!.id,
    company_name: "예시 회사",
  };
  await db
    .insert(settings)
    .values(Object.entries(values).map(([key, value]) => ({ key, value, validFrom: "1900-01-01" })));

  return { member: member!, lead: lead!, officer: officer!, admin: admin!, other: other! };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL 이 없습니다");
  const { db, sql } = connect(url);
  await seed(db);
  await sql.end();
}
