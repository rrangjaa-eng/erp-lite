import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

export type Db = PostgresJsDatabase;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export function connect(url: string) {
  const sql = postgres(url, { onnotice: () => {} });
  return { sql, db: drizzle(sql) };
}

/**
 * 남기는 것이 없는 조회는 한 시점을 읽는다. 여러 번 읽는 사이에 다른 접속이 확정한 것이 섞이면
 * 앞에서 본 줄이 뒤에서 사라진다(READ COMMITTED). 읽기 전용으로는 못 연다:
 * 「막힌 곳」은 능력을 빼 본 결과를 savepoint 안에서 셈하고 되돌린다.
 */
export const snapshot = <T>(db: Db, fn: (tx: Tx) => Promise<T>) =>
  db.transaction(fn, { isolationLevel: "repeatable read" });

export function databaseUrl() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL 이 없습니다");
  return url;
}

let shared: Db | undefined;

/** 처음 쓸 때 연결한다. 빌드에는 DB 가 없어도 된다. */
export function getDb(): Db {
  shared ??= connect(databaseUrl()).db;
  return shared;
}
