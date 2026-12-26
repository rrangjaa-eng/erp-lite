import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, expect, it } from "vitest";
import { connect } from "../../db/client";
import { DATABASE_URL } from "../helpers/db";

const NAME = "erp_migrate_test";
const server = connect(DATABASE_URL);
const url = new URL(DATABASE_URL);
url.pathname = `/${NAME}`;

const drop = () => server.db.execute(sql.raw(`DROP DATABASE IF EXISTS ${NAME} WITH (FORCE)`));
beforeAll(async () => {
  await drop();
  await server.db.execute(sql.raw(`CREATE DATABASE ${NAME}`));
});
afterAll(async () => {
  await drop();
  await server.sql.end();
});

it("db:migrate:prod 는 빈 DB 에 표를 만들고, 다시 돌려도 된다", { timeout: 60_000 }, async () => {
  const run = () =>
    promisify(execFile)("pnpm", ["db:migrate:prod"], {
      env: { ...process.env, DATABASE_URL: url.href },
    });
  await run();
  await run();
  const made = connect(url.href);
  const rows = await made.db.execute(sql`SELECT to_regclass('public.sessions') AS found`);
  await made.sql.end();
  expect(rows[0]?.found).toBe("sessions");
});
