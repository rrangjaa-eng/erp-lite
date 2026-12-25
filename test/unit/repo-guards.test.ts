import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { EVIDENCE_BODY_LIMIT_MB, EVIDENCE_MAX_BYTES } from "../../src/limits";

const files = ["src", "app"].flatMap((dir) =>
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
