import { afterAll, beforeAll, expect, it } from "vitest";
import { connect } from "../../db/client";
import { healthResponse } from "../../src/flow/health";
import { openTestDb } from "../helpers/db";

let conn: Awaited<ReturnType<typeof openTestDb>>;
beforeAll(async () => {
  conn = await openTestDb();
});
afterAll(async () => {
  await conn.sql.end();
});

it("DB 가 답하면 200 { ok: true }", async () => {
  const res = await healthResponse(() => conn.db);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true });
});

// 1번 포트에는 아무도 없다.
it("DB 연결이 안 되면 503, 주소·비밀번호·오류 원문은 안 보인다", async () => {
  const bad = connect("postgres://erp:very-secret@127.0.0.1:1/erp");
  const res = await healthResponse(() => bad.db);
  expect(res.status).toBe(503);
  expect(await res.text()).toBe('{"ok":false}');
  await bad.sql.end();
});

it("DATABASE_URL 이 없어 열지 못해도 503", async () => {
  const res = await healthResponse(() => {
    throw new Error("DATABASE_URL 이 없습니다");
  });
  expect(res.status).toBe(503);
});
