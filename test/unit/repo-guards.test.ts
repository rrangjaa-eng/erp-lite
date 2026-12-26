import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { EVIDENCE_BODY_LIMIT_MB, EVIDENCE_MAX_BYTES } from "../../src/limits";

const files = ["src", "app", "db", "docs", "e2e", "public", "scripts", ".github"].flatMap((dir) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((name) => join(dir, name))
    .filter((path) => statSync(path).isFile()),
);

it("소스에 회사 이름이 박혀 있지 않다", () => {
  expect(files.length).toBeGreaterThan(0);
  expect(files.filter((f) => /plant8/i.test(readFileSync(f, "utf8")))).toEqual([]);
});

it("next dev 가 저장소에 AGENTS.md 를 쓰지 않는다", async () => {
  const { default: config } = await import("../../next.config");
  expect(config.agentRules).toBe(false);
  expect(config.experimental?.agentUpgrade).toBe(false);
});

it("업로드 본문 상한은 limits.ts 에서 계산한다", async () => {
  const { default: config } = await import("../../next.config");
  expect(config.experimental?.serverActions?.bodySizeLimit).toBe(`${EVIDENCE_BODY_LIMIT_MB}mb`);
  expect(EVIDENCE_BODY_LIMIT_MB * 1024 * 1024).toBeGreaterThan(EVIDENCE_MAX_BYTES);
  expect(readFileSync("next.config.ts", "utf8")).not.toMatch(/\d+mb/);
});

// 내용은 보는 사람의 회차에 맞춰 나가야 한다(지출 §4-4). queries.ts 의 readShown 을 거치지 않고 제목을 고르지 않는다.
it("지출결의의 지금 제목을 바로 읽는 곳이 없다", () => {
  expect(files.filter((f) => /\bexpenses\.title\b/.test(readFileSync(f, "utf8")))).toEqual([]);
});

// 개발 서버는 기본으로 서버 행동의 인자를 터미널에 찍는다. 로그인·비밀번호 정하기의 값이 남으면 안 된다.
it("서버 행동의 인자를 로그에 남기지 않는다", async () => {
  const { default: config } = await import("../../next.config");
  expect(config.logging && config.logging.serverFunctions).toBe(false);
});
