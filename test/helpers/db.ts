import { sql } from "drizzle-orm";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { connect } from "../../db/client";
import { buildBasicCompany } from "./basic-company";

export const DATABASE_URL =
  process.env.DATABASE_URL ?? "postgres://postgres:postgres@localhost:5432/erp_test";

/** 시험 파일마다 연결 하나. 마이그레이션은 이미 적용돼 있으면 건너뛴다. */
export async function openTestDb() {
  const conn = connect(DATABASE_URL);
  await migrate(conn.db, { migrationsFolder: "db/migrations" });
  const clear = () =>
    conn.db.execute(
      sql`TRUNCATE teams, users, roles, role_capabilities, user_roles, settings, expense_categories, tax_kinds, tax_kind_versions, approval_routes, route_teams, route_tax_kinds, route_categories, route_steps, admin_events, admin_change_requests, expenses, expense_rounds, expense_round_files, approval_steps, approval_events, payments, evidence_files, sessions RESTART IDENTITY CASCADE`,
    );
  return {
    ...conn,
    /** 모든 표를 비운다. */
    clear,
    /** 모든 표를 비우고 흐름 시험용 5명 회사를 넣는다. */
    async reset() {
      await clear();
      return buildBasicCompany(conn.db);
    },
  };
}
