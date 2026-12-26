/**
 * 코드가 아는 능력의 정본(설정 §3-1). 순서도 그대로 DB enum 이 된다.
 * 민감 여부는 여기 한 곳에만 둔다: 자기 권한 증가 검사·영향 미리보기·역할 화면이 모두 이것만 읽는다.
 */
export const CAPABILITIES = [
  { key: "expense.create", sensitive: false },
  { key: "expense.view_all", sensitive: true },
  { key: "expense.view_account", sensitive: true },
  { key: "expense.manage", sensitive: true },
  { key: "expense.backup_approve", sensitive: true },
  { key: "pay", sensitive: true },
  { key: "settings.people", sensitive: true },
  { key: "settings.roles", sensitive: true },
  { key: "settings.routes", sensitive: true },
  { key: "settings.tax", sensitive: true },
] as const;

export type Capability = (typeof CAPABILITIES)[number]["key"];

const [first, ...rest] = CAPABILITIES;

/** 비어 있지 않은 목록으로 둔다. DB enum 이 그대로 받는다. */
export const CAPABILITY_KEYS: readonly [Capability, ...Capability[]] = [
  first.key,
  ...rest.map((c) => c.key),
];

export const SENSITIVE: ReadonlySet<Capability> = new Set(
  CAPABILITIES.filter((c) => c.sensitive).map((c) => c.key),
);

export const SETTINGS_CAPS = [
  "settings.people",
  "settings.roles",
  "settings.routes",
  "settings.tax",
] as const satisfies readonly Capability[];

/** 「바꾼 기록」·「막힌 곳」 보기. 새 능력 없이 settings.* 중 하나면 된다. */
export function canViewAdmin(caps: ReadonlySet<Capability>): boolean {
  return SETTINGS_CAPS.some((cap) => caps.has(cap));
}
