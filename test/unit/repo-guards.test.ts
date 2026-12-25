import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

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
