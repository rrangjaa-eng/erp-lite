/** 운영 마이그레이션(pnpm db:migrate:prod). drizzle-kit 없이 db/migrations 를 차례로 적용한다. */
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { connect, databaseUrl } from "./client";

const { db, sql } = connect(databaseUrl());
try {
  await migrate(db, { migrationsFolder: "db/migrations" });
  console.log("마이그레이션을 마쳤어요.");
} finally {
  await sql.end();
}
