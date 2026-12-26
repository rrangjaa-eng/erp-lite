import tseslint from "typescript-eslint";

// 금지 구문. 파일마다 예외를 둘 때 규칙 옵션이 통째로 바뀌므로 묶음으로 나눠 조립한다.
const casts = [
  {
    selector:
      "TSAsExpression[expression.type='TSAsExpression'][expression.typeAnnotation.type='TSUnknownKeyword']",
    message: "`as unknown as` 금지",
  },
];
const fallbacks = [
  {
    selector: "LogicalExpression[operator='??'][right.raw=/^[01]n?$/]",
    message: "빈 값을 0·1로 채우지 않는다 (FOUNDATION 1-2)",
  },
  {
    selector: "LogicalExpression[operator='||'][right.raw=/^0n?$/]",
    message: "빈 값을 0으로 채우지 않는다 (FOUNDATION 1-2)",
  },
];
const clock = [
  { selector: "NewExpression[callee.name='Date']", message: "시각은 src/time.ts 에서만" },
  {
    selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
    message: "시각은 src/time.ts 에서만",
  },
];
const rounding = [
  {
    selector: "MemberExpression[object.name='Math'][property.name=/^(round|floor|ceil|trunc)$/]",
    message: "끝처리는 src/money 에서만",
  },
];
// 상태·역할 비교는 각자 한 파일에서만. 화면이나 다른 흐름 코드는 그 결과만 쓴다.
const STATUS = "/^(draft|submitted|approved|rejected|paid)$/";
const statuses = [
  `BinaryExpression[operator=/^[!=]==?$/] > Literal[value=${STATUS}]`,
  `SwitchCase > Literal.test[value=${STATUS}]`,
].map((selector) => ({ selector, message: "상태 비교는 src/flow/machine.ts 에서만" }));
// 코드는 역할 이름·id 를 보지 않고 능력만 본다(설정 §3-1). 식(===)과 drizzle 조건(eq) 둘 다 막는다.
const compared = [
  "BinaryExpression[operator=/^[!=]==?$/]",
  "CallExpression[callee.name=/^(eq|ne)$/]",
];
const roleName = "MemberExpression[property.name='name'][object.name=/role/i]";
const roleId = "MemberExpression[property.name=/^roleIds?$/]";
const roles = [
  "BinaryExpression[operator=/^[!=]==?$/] > MemberExpression[property.name='role']",
  ...compared.flatMap((at) => [
    `${at}:has(> ${roleName}) > Literal`,
    `${at}:has(> ${roleId}) > Literal[raw=/^\\d+$/]`,
  ]),
].map((selector) => ({ selector, message: "역할 이름·id로 판정하지 않는다(능력만)" }));
const owned = [...statuses, ...roles];
const syntax = (...groups) => ({ "no-restricted-syntax": ["error", ...groups.flat()] });

const dbImports = [
  { regex: "(^|/)db(/|$)", message: "db 는 src/flow 에서만" },
  { regex: "^(drizzle-orm|postgres)(/|$)", message: "db 는 src/flow 에서만" },
];
const imports = (...patterns) => ({
  "no-restricted-imports": ["error", { patterns: patterns.flat() }],
});

export default tseslint.config(
  { ignores: [".next/**", "node_modules/**", "next-env.d.ts"] },
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/ban-ts-comment": [
        "error",
        { "ts-ignore": true, "ts-nocheck": true, "ts-expect-error": "allow-with-description" },
      ],
      "no-empty": ["error", { allowEmptyCatch: false }],
      "no-restricted-properties": [
        "error",
        { property: "waitForTimeout", message: "고정 대기 금지, 웹 우선 단정을 쓴다" },
      ],
      ...syntax(casts, fallbacks, clock, rounding, owned),
    },
  },
  { files: ["src/time.ts"], rules: syntax(casts, fallbacks, rounding, owned) },
  { files: ["src/money/**"], rules: syntax(casts, fallbacks, clock, owned) },
  { files: ["src/flow/machine.ts"], rules: syntax(casts, fallbacks, clock, rounding, roles) },
  { files: ["test/**"], rules: syntax(casts, clock, rounding) },
  { files: ["test/helpers/clock.ts"], rules: syntax(casts, rounding) },
  { ignores: ["db/**", "src/flow/**", "test/**"], rules: imports(dbImports) },
  {
    files: ["src/money/**"],
    rules: imports(dbImports, [
      { regex: "(^|/)flow(/|$)", message: "money 는 flow 를 모른다" },
      { regex: "(^|/)time(\\.[tj]s)?$", message: "money 는 시계를 모른다" },
    ]),
  },
  {
    files: ["test/**"],
    ignores: ["test/helpers/**"],
    rules: imports([
      { regex: "\\.(test|spec)(\\.[tj]sx?)?$", message: "공용 코드는 test/helpers 로" },
    ]),
  },
);
