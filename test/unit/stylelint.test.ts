import stylelint from "stylelint";
import { expect, it } from "vitest";

/** 화면 CSS 한 조각을 저장소 설정으로 검사해 걸린 규칙 이름을 돌려준다. */
async function rules(css: string, file = "app/fixture.css") {
  const { results } = await stylelint.lint({ code: css, codeFilename: file });
  return results.flatMap((r) => r.warnings.map((w) => w.rule));
}

it.each([
  ["색 직접 쓰기", "a { color: #fff; }"],
  ["줄여 쓴 테두리의 색", "a { border: 1px solid #fff; }"],
  ["색 이름", "a { border: 1px solid red; }"],
  ["rgb 함수", "a { outline: 1px solid rgb(0 0 0); }"],
  ["바탕", "a { background: white; }"],
  ["그림자", "a { box-shadow: 0 1px 2px var(--line); }"],
  ["글꼴", "a { font-family: Arial, sans-serif; }"],
  ["모서리", "a { border-radius: 8px; }"],
  ["글자 크기", "a { font-size: 13px; }"],
  ["글자 굵기", "a { font-weight: 600; }"],
  ["원시 값", "a { color: var(--raw-red); }"],
  ["줄여 쓴 값 속 원시 값", "a { border: 1px solid var( --raw-red ); }"],
  ["이름을 바꿔 쓴 원시 값", "a { --mine: var(--raw-red); }"],
])("막는다: %s", async (_, css) => {
  expect(await rules(css)).not.toEqual([]);
});

it("역할 토큰은 통과한다", async () => {
  const css = `a {
    color: var(--text);
    background: var(--bg-page);
    border: 1px solid var(--line);
    border-color: transparent;
    border-radius: var(--radius-sm);
    box-shadow: inset 3px 0 var(--point);
    font: inherit;
    font-family: var(--font);
    font-size: var(--fs-md);
    font-weight: var(--fw-bold);
  }`;
  expect(await rules(css)).toEqual([]);
});

it("tokens.css 는 값을 직접 쓴다", async () => {
  expect(await rules(":root { --raw-red: #c62f3a; }", "docs/design/tokens.css")).toEqual([]);
});
