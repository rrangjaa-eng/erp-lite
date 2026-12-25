/** 화면 시험 전용: 시험 DB 를 지우고 새로 만든다. 마이그레이션·시드는 뒤이어 pnpm 명령이 한다. */
import { fileURLToPath } from "node:url";
import postgres from "postgres";

/** 실수로 다른 DB 를 지우지 않도록 이름이 _e2e 로 끝나는 것만 받는다. */
export function e2eDatabaseName(url: string) {
  const name = new URL(url).pathname.slice(1);
  if (!/^[a-z0-9_]+_e2e$/.test(name)) throw new Error("이름이 _e2e 로 끝나는 DB 만 지웁니다");
  return name;
}

async function reset(url: string) {
  const name = e2eDatabaseName(url);
  const server = new URL(url);
  server.pathname = "/postgres";
  const sql = postgres(server.href, { onnotice: () => {} });
  await sql`DROP DATABASE IF EXISTS ${sql(name)} WITH (FORCE)`;
  await sql`CREATE DATABASE ${sql(name)}`;
  await sql.end();
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await reset(process.env.DATABASE_URL ?? "");
}
