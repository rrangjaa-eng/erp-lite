import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";

const tokens = () => readFileSync("docs/design/tokens.css", "utf8");
const screens = readdirSync("app", { recursive: true, encoding: "utf8" })
  .map((name) => join("app", name))
  .filter((path) => /\.(css|tsx)$/.test(path) && statSync(path).isFile());

it("토큰에 확정 노랑·빨강이 있고 하늘색이 없다", () => {
  expect(tokens()).toContain("--raw-yellow:#ffed5c");
  expect(tokens()).toContain("--raw-red:#c62f3a");
  expect(tokens()).not.toMatch(/#87ceeb|skyblue|#0ea5e9/i);
});

it("화면의 색은 tokens.css 에만 있다", () => {
  expect(screens.length).toBeGreaterThan(0);
  const literal = /#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i;
  expect(screens.filter((f) => literal.test(readFileSync(f, "utf8")))).toEqual([]);
});

it("글꼴 파일 선언은 한 곳뿐이다", () => {
  const styles = [...screens, "docs/design/tokens.css"];
  const declared = styles.filter((f) => readFileSync(f, "utf8").includes("@font-face"));
  expect(declared).toEqual(["app/globals.css"]);
});

it("비교용 글꼴(fonts2)은 저장소에 없다", () => {
  expect(existsSync("public/fonts2")).toBe(false);
  expect(existsSync("docs/design/fonts2")).toBe(false);
});
