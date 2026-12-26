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

const FONT_DIR = "public/fonts/pretendard";
const FONT_CSS = `${FONT_DIR}/pretendard-dynamic-subset.css`;

it("글꼴을 가리키는 곳은 app/globals.css 의 @import 한 곳이다", () => {
  const styles = [...screens, "docs/design/tokens.css"];
  const read = (f: string) => readFileSync(f, "utf8");
  expect(styles.filter((f) => read(f).includes("@font-face"))).toEqual([]);
  expect(styles.filter((f) => /fonts\/|\.woff2?/.test(read(f)))).toEqual(["app/globals.css"]);
  expect(read("app/globals.css")).toContain(`@import "../${FONT_CSS}";`);
});

it("글꼴 조각 파일과 라이선스가 저장소에 모두 있다", () => {
  const files = [...readFileSync(FONT_CSS, "utf8").matchAll(/url\(\.\/([^)]+)\)/g)].map(
    (m) => `${FONT_DIR}/${m[1]}`,
  );
  expect(files.length).toBeGreaterThan(0);
  expect(files.filter((f) => !existsSync(f))).toEqual([]);
  expect(readFileSync(`${FONT_DIR}/LICENSE.txt`, "utf8")).toContain("SIL OPEN FONT LICENSE");
});

it("비교용 글꼴(fonts2)은 저장소에 없다", () => {
  expect(existsSync("public/fonts2")).toBe(false);
  expect(existsSync("docs/design/fonts2")).toBe(false);
});
