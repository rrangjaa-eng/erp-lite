import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";

export type Db = PostgresJsDatabase;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export function connect(url: string) {
  const sql = postgres(url, { onnotice: () => {} });
  return { sql, db: drizzle(sql) };
}

let shared: Db | undefined;

/** 처음 쓸 때 연결한다. 빌드에는 DB 가 없어도 된다. */
export function getDb(): Db {
  if (!shared) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL 이 없습니다");
    shared = connect(url).db;
  }
  return shared;
}
