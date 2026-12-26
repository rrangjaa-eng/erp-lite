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

/** 역할과 사람을 둘 다 관리하는 사람이 「열쇠」를 가진 사람이다(설정 §3-3). */
export const KEY_CAPS = ["settings.roles", "settings.people"] as const satisfies readonly Capability[];

/**
 * 그 사람의 아이디·비밀번호를 정해도 되는가(정할 수 있으면 그 사람으로 들어갈 수 있다).
 * 내 것은 되고, 남의 것은 열쇠를 가진 사람이 아니고 그 능력이 모두 내게도 있을 때만.
 * 열쇠를 가진 사람의 것은 본인과 admin:recover 만 정한다. 서버와 화면이 같이 쓴다.
 */
export function canSetPasswordOf(
  actor: ReadonlySet<Capability>,
  target: ReadonlySet<Capability>,
  isSelf: boolean,
): boolean {
  if (!actor.has("settings.people")) return false;
  if (isSelf) return true;
  if (KEY_CAPS.every((cap) => target.has(cap))) return false;
  return [...target].every((cap) => actor.has(cap));
}
