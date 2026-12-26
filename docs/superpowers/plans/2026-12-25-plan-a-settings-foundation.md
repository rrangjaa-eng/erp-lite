# 계획 A: 범용 설정 기초 + 첫 화면 3개 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 역할·능력·팀·결재 순서·비목·세금 종류·본인 처리 스위치를 회사 데이터로 두고, 모든 관리자 쓰기를 `adminWrite` 한 곳(잠금·마지막 열쇠·두 사람 규칙·기록)으로 지나게 하며, 지금 지출 흐름을 그 위로 옮기고, 화면 「사람」「팀·팀장」「결재가 막힌 곳」을 만든다.

**Architecture:** 코드가 아는 낱말(능력 10개·담당 종류·세금 방식)은 `src/flow`의 상수, 조합(역할·결재 순서·세금 종류·비목)은 DB 표. 자격 판정은 SQL 조각 하나(`src/flow/qualify.ts`)를 결재선 풀기·행동 때 확인·결재함·막힌 곳이 함께 쓴다. 순수 판정(`chooseRoute`·`validateRoutes`)은 단위 시험, DB가 필요한 판정과 증명표 4회사는 `pnpm test:db`.

**Tech Stack:** Next.js App Router(Server Actions) · TypeScript strict · Drizzle ORM · PostgreSQL · Vitest · zod · pnpm. 새 의존성 없음(아래 「사용자 승인 필요」 참고).

**Spec:** `docs/superpowers/specs/2026-12-25-admin-settings-design.md`(이하 「설정」) · `docs/superpowers/specs/2026-12-25-expense-flow-design.md`(이하 「지출」, §8 R1–R21). 둘 다 사용자 확인 12/25 19:38 KST 「좋아 코드 진행해봐」. 만드는 순서는 설정 §12 (i).

## Global Constraints

- 금액은 정수 원, 세율은 만분율 정수. 부동소수로 돈을 셈하지 않는다. 공급가 구간은 `0 ≤ min < max ≤ MAX_WON`(`src/limits.ts`).
- 층은 `src/money`(순수 계산, DB·시계 import 금지) · `src/flow`(상태·권한·DB) · `app/`(화면, db import 금지 — 지금 eslint 규칙). 새 층 없음. 명령 진입점은 지금처럼 `db/` 아래 얇은 파일.
- `any` 금지, `as unknown as` 금지, 빈 값을 0·1로 채우지 않음(지금 eslint).
- **코드는 역할 이름·역할 id를 보지 않고 능력만 본다**(설정 §3-1). `roles.name` 비교와 역할 id 숫자 리터럴 비교는 린트로 막는다.
- 민감 여부는 `CAPABILITIES`의 `sensitive` 한 곳(9개, `expense.create`만 아님).
- 모든 설정 표 쓰기는 `src/flow/admin*.ts`·`db/seed.ts`·`test/`만(설정 §8).
- 상태는 그 표의 칸에 둔다. `admin_events`·`approval_events`는 덧붙이기만(UPDATE·DELETE 거부 트리거).
- 마이그레이션은 쌓인 데이터가 없으므로 `db/migrations/`를 비우고 다시 만든다(D-022): `0000_init.sql`(drizzle-kit generate) + `0001_guards.sql`(`drizzle-kit generate --custom --name=guards`, 트리거·함수 손글씨). 다시 만들 때마다 두 파일 모두 새로.
- 문구는 해요체, 짧게. 화면 문구는 설정 §3-3·§5-7·§11의 글자를 그대로 쓴다.
- 커밋 제목 영어 접두어(feat/fix/docs/chore/test) + 한국어 본문, 한 커밋 한 의도. 끝에 `Co-Authored-By` 줄.
- 실제 회사 이름·비밀값·이메일을 파일에 넣지 않는다. 증명표 회사는 `c1`~`c4`, 사람은 설정 §10의 글자 이름(A, B, …)만.
- 부를 스킬: 모든 코드 과제 `superpowers:test-driven-development`, 실패는 `superpowers:systematic-debugging`, 커밋·「됐다」 전 `superpowers:verification-before-completion`, 화면 과제는 먼저 디자인 점검 스킬(design-gate). PR 본문에 실제로 부른 스킬과 시각(KST).

## PR 나누기 (CLAUDE.md §4·§5)

- **PR A1 (과제 1–11)**: 마이그레이션·권한·지급이 바뀐다 → CI 초록 + **Codex 독립 검토 1회**(그때 최신 모델, 추론 medium, 안 되면 Opus) → **사용자가 머지**. draft로 연다.
- **PR A2 (과제 12–16)**: 화면 → CI 초록 + 화면 확인 1회 → 화면 PR이지만 서버 행동이 권한을 부르므로 머지는 사용자에게 묻는다.
- PR마다 `docs/PROGRESS.md` 한 줄, 막지 않는 지적은 `docs/FOLLOWUPS.md` 한 줄.

## Review Focus

1. **동시 관리자 쓰기 두 개가 각자 마지막 열쇠를 지움**(A가 B를, B가 A를 비활성) → 하나는 `LAST_KEY`로 거부돼야 한다. 시험: 과제 7 `"동시에 서로를 비활성으로 돌리면 하나만 된다"`.
2. **로그인 뒤 비활성이 된 사람의 쿠키** → 모든 행동·조회·증빙 내려받기가 `UNAUTHENTICATED`. 시험: 과제 10 `"비활성으로 바뀐 사람은 쿠키가 있어도 아무것도 못 한다"`.
3. **승인 요청 뒤 대상이 바뀜**(요청 base version과 지금 version이 다름) → 승인 시 `expired`, 아무것도 안 바뀜. 시험: 과제 8 `"요청 뒤 대상이 바뀌면 승인 때 expired"`.
4. **제출 뒤 스위치를 끔**(본인 처리 단계가 남아 있음) → 그 단계는 `STEP_NOT_QUALIFIED`이고 막힌 곳 ⓑ에 나온다. 시험: 과제 10 `"스위치를 끄면 남은 본인 처리 단계가 막힌다"`·과제 6 ⓑ 사례.
5. **자기 자신을 비활성으로 돌리거나 자기 역할을 빼는 마지막 관리자** → `LAST_KEY`. 시험: 과제 7 `"혼자 남은 관리자는 자기를 비활성으로 못 돌린다"`.

---

## 파일 지도

| 파일 | 책임 |
|---|---|
| `src/flow/capabilities.ts` (새) | `CAPABILITIES` 10개·`sensitive`·`SETTINGS_CAPS`·`canViewAdmin` (DB 없음) |
| `src/flow/access.ts` (새) | `Actor`·`capabilitiesOf`·`loadActor`·`loginableKeyHolders` |
| `src/flow/route-types.ts` (새) | 결재 순서·단계·출처 타입 |
| `src/flow/routes.ts` (새) | `chooseRoute`·`validateRoutes`(순수) · `loadRoutes`(DB) |
| `src/flow/qualify.ts` (새) | SQL 조각: `qualifiesForSource`·`othersFor`·`stepQualified` |
| `src/flow/resolve.ts` (새) | `resolveRoute`(DB, qualify 조각만 사용) · `eligibleStepsOf` |
| `src/flow/blocked.ts` (새) | `submittability`·`blockedList`(ⓐ~ⓕ) |
| `src/flow/admin.ts` (새) | `adminWrite`·`previewAdminChange`·`revertAdminEvent`·`install`·`recover` |
| `src/flow/admin-apply.ts` (새) | 변경 종류별 표 쓰기와 before/after |
| `src/flow/admin-requests.ts` (새) | 권한 증가 요청 승인·거절·만료 |
| `src/flow/starter.ts` (새) | 처음 틀(역할 3·기본 순서·세금 종류 5·비목 1·스위치 꺼짐) 상수 |
| `src/flow/tax-params.ts` (새, `rates.ts` 대체) | 세금 방식별 zod 하나 `parseTaxParams`·`taxParamsOn` |
| `src/flow/admin-queries.ts` (새) | 화면용 조회(사람·팀·요청) |
| `src/flow/{permissions,session,transition,queries,amounts,input,errors}.ts` (고침) | 과제 10 |
| `src/money/tax.ts`·`defaults.ts` (고침/삭제) | 과제 9 |
| `db/schema.ts`·`db/migrations/*`·`db/seed.ts`·`db/admin-cli.ts`(새) | 과제 2·9·10·11 |
| `test/helpers/companies.ts` (새) | 증명표 4회사 시험 자료 |
| `app/settings/**`·`public/fonts/pretendard/**`·`docs/design/{tokens.css,SYSTEM.md}` (새) | 과제 12–16 |

---

### Task 1: 능력 목록과 역할 이름 금지 린트

**Files:**
- Create: `src/flow/capabilities.ts`
- Modify: `eslint.config.js`(역할 이름 금지 묶음 추가), `test/unit/lint-rules.test.ts`
- Test: `test/unit/flow/capabilities.test.ts`

**Interfaces:**
- Produces:
  - `export const CAPABILITIES: readonly { key: Capability; sensitive: boolean }[]` — 순서·키는 설정 §3-1 표 그대로: `expense.create`(false) · `expense.view_all` · `expense.view_account` · `expense.manage` · `expense.backup_approve` · `pay` · `settings.people` · `settings.roles` · `settings.routes` · `settings.tax`(모두 true)
  - `export type Capability`(위 10개 문자열 합), `export const CAPABILITY_KEYS: readonly Capability[]`, `export const SENSITIVE: ReadonlySet<Capability>`
  - `export const SETTINGS_CAPS = ["settings.people","settings.roles","settings.routes","settings.tax"] as const`
  - `export function canViewAdmin(caps: ReadonlySet<Capability>): boolean` — `SETTINGS_CAPS` 중 하나라도

- [ ] **Step 1: 실패 시험**

```ts
it("능력은 10개이고 민감은 expense.create 빼고 9개", () => {
  expect(CAPABILITY_KEYS).toHaveLength(10);
  expect([...SENSITIVE].sort()).toEqual(CAPABILITY_KEYS.filter((k) => k !== "expense.create").sort());
});
it("막힌 곳·기록 보기는 settings.* 하나면 된다", () => {
  expect(canViewAdmin(new Set(["settings.tax"]))).toBe(true);
  expect(canViewAdmin(new Set(["expense.manage", "pay"]))).toBe(false);
  expect(canViewAdmin(new Set())).toBe(false);
});
```
lint-rules.test.ts에 걸려야 하는 사례 추가: `["export const a = (r: R) => r.name === '관리자';", "src/flow/x.ts", syntax]`, `["export const a = (r: R) => r.roleId === 3;", "src/flow/x.ts", syntax]`, `["export const a = (u: U) => u.role === 'admin';", "src/flow/permissions.ts", syntax]`(예외였던 permissions.ts도 이제 걸림). 걸리지 않아야 하는 사례: `"export const a = (t: T) => t.name === n;"`(변수 비교는 허용).

- [ ] **Step 2: 실행해 실패 확인** — `pnpm test test/unit/flow/capabilities.test.ts test/unit/lint-rules.test.ts` → 모듈 없음·린트 사례 실패.
- [ ] **Step 3: 구현** — `capabilities.ts`는 DB import 없음. eslint: `roles` 묶음을 모든 파일에 적용(permissions.ts 예외 삭제)하고 선택자 둘 추가 — `BinaryExpression[operator=/^[!=]==?$/]:has(MemberExpression[property.name='name'][object.name=/role/i]) > Literal`, `BinaryExpression[operator=/^[!=]==?$/]:has(MemberExpression[property.name=/^roleIds?$|^roleId$/]) > Literal[raw=/^\d+$/]`. 메시지 「역할 이름·id로 판정하지 않는다(능력만)」.
- [ ] **Step 4: 통과 확인** — 같은 명령 PASS, `pnpm lint`는 지금 permissions.ts의 `actor.role` 비교 때문에 **실패해도 된다**(과제 10에서 없어짐). 이 커밋에서는 permissions.ts 줄에 `// eslint-disable-next-line no-restricted-syntax -- 과제 10에서 지움`을 달아 CI를 초록으로 둔다(과제 10 Step 1이 이 주석이 없음을 확인).
- [ ] **Step 5: 커밋** — `feat: add capability list and ban role-name checks`

### Task 2: 설정 표 스키마와 0000_init 다시 만들기(덧붙이는 표만)

옛 칸(`users.role`·`expenses.payer_id`·`tax_rule`·`approval_steps.approver_role`)은 과제 10에서 지운다. 이 과제는 새 표·새 칸만 더해 지금 코드가 계속 돈다.

**Files:**
- Modify: `db/schema.ts`
- Replace: `db/migrations/0000_init.sql`, `db/migrations/meta/*`; Create: `db/migrations/0001_guards.sql`
- Modify: `test/helpers/db.ts`(TRUNCATE 목록에 새 표)
- Test: `test/db/settings-constraints.test.ts`

**Interfaces:**
- Consumes: `CAPABILITY_KEYS`(과제 1) → `capabilityEnum = pgEnum("capability", CAPABILITY_KEYS)`
- Produces(표·칸, 설정 §3-2·§4·§5-1·§5-3·§8·§9 그대로):
  - `teams`: + `name` unique, `leadUserId`(FK users, null), `version`
  - `users`: + `active boolean not null default true`, `version`
  - `roles`(id, name unique, version, archivedAt) · `roleCapabilities`(roleId, capability) PK · `userRoles`(userId, roleId) PK
  - `approvalRoutes`(id, documentType enum `expense`, name, priority int null, minSupplyKrw, maxSupplyKrw, version, archivedAt) + CHECK `priority is null → 조건 칸 null`, unique(documentType, priority), 부분 unique(documentType) where priority is null and archived_at is null, CHECK 구간 `0 ≤ min < max ≤ MAX_WON`(null 허용)
  - `routeTeams`·`routeTaxKinds`·`routeCategories`(route_id, x_id) PK
  - `routeSteps`(routeId, seq) PK · isPay · assigneeKind enum(`team_lead`,`role`,`person`) · roleId · userId + CHECK 짝(`team_lead`⇒둘 다 null, `role`⇒roleId만, `person`⇒userId만) + 부분 unique(routeId) where isPay
  - `expenseCategories`(id, name unique, active, version)
  - `taxKinds`(id, name unique, method `taxRuleEnum`, archivedAt, version) · `taxKindVersions`(kindId, validFrom) PK, params jsonb
  - `settings`는 이 과제에서 건드리지 않는다(지금 코드가 세율·옛 키를 읽음). 새 모양은 과제 9.
  - `adminEvents`(id, at, actorId null(설치·복구는 null), kind enum 설정 §8 12개, target text, before jsonb, after jsonb, impact jsonb, alone boolean not null default false, reason text)
  - `adminChangeRequests`(id, requestedBy, change jsonb, baseVersions jsonb, status enum `pending·approved·rejected·expired`, decidedBy, decidedAt, reason, createdAt)
  - `expenses`: + `categoryId`(FK, 과제 9 전까지 null 허용), `taxKindId`(FK, 과제 9 전까지 null 허용), `selfHandling boolean`, `submitTeamId`(FK teams), `routeSnapshot jsonb` — 마지막 셋은 제출 때 박는 현재 회차 근거(계획 B에서 `expense_rounds`로 옮김)
  - `approvalSteps`: + `isPay boolean not null default false`, `sourceKind` enum(`team_lead`,`role`,`person`,`backup`,`pay_fallback`,`self`) null 허용(과제 10에서 not null), `sourceTeamId`·`sourceRoleId`·`sourceUserId`, `actorId`(과제 10에서 not null)
- `0001_guards.sql`: 함수 `deny_change()` + 트리거 `admin_events_append_only`·`approval_events_append_only`(BEFORE UPDATE OR DELETE → raise) — R7 근원; `tax_kinds_method_fixed`(BEFORE UPDATE OF method, 값이 다르면 raise).

- [ ] **Step 1: 실패 시험** (`test/db/settings-constraints.test.ts`)

```ts
it("admin_events 는 고치거나 지울 수 없다", ...)        // update·delete 모두 reject, 메시지에 "append-only"
it("approval_events 도 고치거나 지울 수 없다", ...)      // R7
it("세금 종류 방식은 만든 뒤 바꿀 수 없다", ...)          // update method → reject, name 바꾸기는 됨
it("기본 결재 순서는 문서 종류마다 하나", ...)            // priority null 두 줄 → reject, 하나를 archived 로 두면 됨
it("우선순위는 겹칠 수 없다", ...)
it("공급가 구간 경계", ...)  // (0,1) 됨 · (-1,null) 거부 · (5,5) 거부 · (null, MAX_WON) 됨 · (null, MAX_WON+1) 거부
it("단계 담당 종류와 칸 짝", ...) // role 인데 roleId null → 거부, person 인데 roleId 있음 → 거부
it("지급 단계는 순서마다 하나", ...)
it("팀 이름·역할 이름·비목 이름은 겹칠 수 없다", ...)
```
- [ ] **Step 2: 실패 확인** — `pnpm db:generate` 전이라 `pnpm test:db test/db/settings-constraints.test.ts` → 표 없음.
- [ ] **Step 3: 구현** — schema.ts에 위 표. `rm -r db/migrations && pnpm db:generate --name=init && pnpm drizzle-kit generate --custom --name=guards` 후 `0001_guards.sql`에 트리거 작성. 로컬 DB는 비우고 다시 적용.
- [ ] **Step 4: 통과 확인** — `pnpm test:db` 전체 PASS(지금 시험 포함), `pnpm check` PASS.
- [ ] **Step 5: 커밋** — `feat: add settings tables and append-only guards`

### Task 3: 사람의 능력 `capabilitiesOf`와 열쇠 보유자

**Files:**
- Create: `src/flow/access.ts`
- Test: `test/db/access.test.ts`

**Interfaces:**
- Consumes: 과제 1·2
- Produces:
  - `export type Actor = { id: number; caps: ReadonlySet<Capability> }` (과제 10에서 `permissions.ts`의 옛 `Actor`를 대체)
  - `export function capsOfSql(userId: SQL | number): SQL` — 「활성 사용자의 역할 능력 합집합」 하위 질의 하나(`can()`·목록·막힌 곳·미리보기가 공유)
  - `export function holdsCap(userId: SQL | number, cap: Capability): SQL<boolean>` — 활성 + 능력 보유
  - `export async function capabilitiesOf(tx: Tx, userId: number): Promise<Set<Capability>>` — 비활성·없음이면 빈 집합
  - `export async function loadActor(db: Db | Tx, userId: number): Promise<Actor>` — 없음·비활성 → `AppError("UNAUTHENTICATED")`
  - `export async function loginableKeyHolders(tx: Tx): Promise<number[]>` — 활성이고 `settings.roles`와 `settings.people`을 **둘 다** 가진 사람(로그인 전 단계라 「로그인할 수 있는」 = 활성, 설정 §3-3)

- [ ] **Step 1: 실패 시험**: `"여러 역할의 능력은 합집합"` · `"비활성이면 능력 없음"` · `"능력 없는 역할만 있으면 빈 집합"` · `"보관된 역할도 맡은 사람이 있으면 능력은 그대로"`(보관은 맡은 사람 0명일 때만 되므로 보관 역할에 사람이 붙지 않음을 과제 7이 막음 — 여기서는 합집합만) · `"열쇠는 두 능력을 한 사람이 다 가져야 센다"`(roles만 가진 X, people만 가진 Y → `[]`) · `"없는 사람·비활성은 loadActor 가 UNAUTHENTICATED"`.
- [ ] **Step 2**: `pnpm test:db test/db/access.test.ts` → FAIL(모듈 없음).
- [ ] **Step 3**: 위 시그니처 구현. `capsOfSql`은 `user_roles join role_capabilities join users where users.active`.
- [ ] **Step 4**: PASS.
- [ ] **Step 5: 커밋** — `feat: compute capabilities from roles`

### Task 4: 결재 순서 고르기·저장 검증(순수)과 증명표 자료

**Files:**
- Create: `src/flow/route-types.ts`, `src/flow/routes.ts`, `test/helpers/companies.ts`
- Test: `test/unit/flow/routes.test.ts`

**Interfaces:**
- Produces (`route-types.ts`):
  - `type AssigneeKind = "team_lead" | "role" | "person"`
  - `type StepDef = { seq: number; isPay: boolean; kind: AssigneeKind; roleId: number | null; userId: number | null }`
  - `type RouteDef = { id: number; version: number; name: string; priority: number | null; teamIds: number[]; minSupply: number | null; maxSupply: number | null; taxKindIds: number[]; categoryIds: number[]; steps: StepDef[] }` — 회차에 박는 `routeSnapshot`도 이 모양
  - `type SourceKind = "team_lead" | "role" | "person" | "backup" | "pay_fallback" | "self"`
  - `type RouteQuery = { teamId: number; supply: number; taxKindId: number; categoryId: number }`
  - `type RouteIssue = { routeId: number | null; code: "NO_DEFAULT" | "PRIORITY_DUP" | "NO_APPROVAL_STEP" | "PAY_STEP" | "PAY_CAP_MISSING" | "SUPPLY_RANGE" | "REF_DEAD" | "SHADOWED"; message: string }`
- Produces (`routes.ts`):
  - `chooseRoute(routes: readonly RouteDef[], q: RouteQuery): RouteDef` — 보관 안 된 조건 순서를 priority 오름차순, 모든 조건 만족한 첫 것, 없으면 기본. 기본이 없으면 `AppError("SETTING_INVALID", "approval_routes")`
  - `validateRoutes(routes: readonly RouteDef[], refs: RouteRefs): RouteIssue[]` — `RouteRefs = { teams: ReadonlySet<number>; roleCaps: ReadonlyMap<number, ReadonlySet<Capability>>; users: ReadonlyMap<number, { active: boolean; caps: ReadonlySet<Capability> }>; taxKinds: ReadonlySet<number>; categories: ReadonlySet<number> }`. 문구는 설정 §5-7 그대로. `SHADOWED`(한 번도 안 고르는 순서)는 경고 — 같은 조건을 더 작은 priority가 완전히 덮는 경우만.
  - `loadRoutes(tx: Tx, docType: "expense"): Promise<RouteDef[]>` (DB, 과제 5부터 씀)
- Produces (`test/helpers/companies.ts`): `export const COMPANIES = { c1, c2, c3, c4 }` — 각 값은 `{ teams, people, roles, routes, taxKinds, categories, selfHandling }` 글자 자료(설정 §10 그대로, 사람은 글자 이름과 §10의 id 순서). c2는 팀마다 팀장 + 팀원 1명이면 된다(60명 불필요). `export async function buildCompany(db: Db, key: keyof typeof COMPANIES): Promise<Ids>` — `Ids = { user(name: string): number; team(name: string): number; role(name: string): number; route(name: string): number; taxKind(name: string): number; category(name: string): number }`(시험 안에서만 이름을 쓴다. `src/`는 이름을 모름). 이 과제에서는 `routesOf(key): RouteDef[]`(DB 없이 id를 순서대로 매긴 순수판)만 쓴다.

- [ ] **Step 1: 실패 시험**

```ts
describe("chooseRoute", () => {
  const c2 = routesOf("c2");
  it.each([
    [2_999_999, "기본"], [3_000_000, "3백만 이상"], [29_999_999, "3백만 이상"],
    [30_000_000, "3천만 이상"], [0, "기본"], [MAX_WON, "3천만 이상"],
  ])("c2 공급가 %i → %s", (supply, name) =>
    expect(chooseRoute(c2, { teamId: 1, supply, taxKindId: 1, categoryId: 1 }).name).toBe(name));
  it("보관된 조건 순서는 고르지 않는다", ...);
  it("팀·세금 종류·비목 조건은 모두 맞아야 고른다", ...);
  it("기본이 없으면 SETTING_INVALID", ...);
});
describe("validateRoutes", () => {
  it("처음 틀과 증명표 4회사는 문제 없음", () => { for (const k of ["c1","c2","c3","c4"]) expect(validateRoutes(routesOf(k), refsOf(k)).filter(i => i.code !== "SHADOWED")).toEqual([]); });
  it.each([
    ["기본 없음", "NO_DEFAULT", "기본 결재 순서가 하나 있어야 해요."],
    ["priority 2 두 개", "PRIORITY_DUP", "우선순위 2가 겹쳐요."],
    ["지급 단계가 중간", "PAY_STEP", "지급 단계는 하나, 맨 끝에 있어야 해요."],
    ["지급 role 에 pay 없음", "PAY_CAP_MISSING", "이 역할에는 '지급' 능력이 없어요."],
    ["min 5 max 5", "SUPPLY_RANGE", "'이상'이 '미만'보다 작아야 해요."],
    ["min -1", "SUPPLY_RANGE", ...], ["max MAX_WON+1", "SUPPLY_RANGE", ...], ["min 1.5", "SUPPLY_RANGE", ...],
    ["승인 단계 0개", "NO_APPROVAL_STEP", ...], ["비활성 person", "REF_DEAD", ...],
  ])("%s", ...);
});
```
- [ ] **Step 2**: `pnpm test test/unit/flow/routes.test.ts` → FAIL.
- [ ] **Step 3**: 구현. 정수 검사는 `Number.isSafeInteger`.
- [ ] **Step 4**: PASS. **Step 5: 커밋** — `feat: choose and validate approval routes`

### Task 5: 자격 SQL 조각과 결재선 풀기 `resolveRoute`

같은 정의를 두 번 쓰지 않으려고 **풀기도 SQL 조각으로** 후보를 찾는다(설정 §5-5 「resolveRoute도 같은 정의」).

**Files:**
- Create: `src/flow/qualify.ts`, `src/flow/resolve.ts`
- Modify: `src/flow/errors.ts`(코드 추가: `STEP_NOT_QUALIFIED`, `LAST_KEY`, `ALREADY_INSTALLED`, `ROUTE_INVALID`)
- Test: `test/db/resolve.test.ts`

**Interfaces:**
- Consumes: `holdsCap`(과제 3), `RouteDef`·`SourceKind`(과제 4), `buildCompany`(과제 4)
- Produces (`qualify.ts`):
  - `type SourceRef = { kind: SourceKind; teamId: SQL | number | null; roleId: SQL | number | null; userId: SQL | number | null; isPay: boolean }`
  - `qualifiesForSource(userId: SQL, src: SourceRef): SQL<boolean>` — 설정 §5-5 표 위 다섯 줄(team_lead: 활성 · 그 팀 지금 팀장 / role: 활성 · 역할 보유 / person: 활성 · 같은 사람 / backup: `holdsCap(backup_approve)` / 지급(isPay, self 아님): 활성 · `pay` · 작성자 아님은 부르는 쪽 조건)
  - `othersFor(kind: "approve" | "pay", authorId: SQL | number, snapshot: SQL | RouteDef): SQL` — 사용자 id 집합. 승인: 활성·작성자 아님·(`backup_approve` **또는** snapshot의 어느 승인 단계 출처 자격). 지급: 활성·작성자 아님·`pay`
  - `stepQualified(step: typeof approvalSteps, e: typeof expenses, userId: SQL | number): SQL<boolean>` — 설정 §5-5 표 전체(본인 처리 줄: `e.selfHandling` 참 · 활성 · 지급이면 `pay` · **지금** `settings.self_handling.enabled` · `not exists othersFor(...)`; 넘겨받음 줄은 계획 B의 reassign과 함께 — 지금은 출처 자격만)
- Produces (`resolve.ts`):
  - `type ResolvedStep = { seq: number; isPay: boolean; source: SourceKind; sourceTeamId: number | null; sourceRoleId: number | null; sourceUserId: number | null; actorId: number }`
  - `type BlockReason = "TEAM_LEAD_MISSING" | "ROLE_EMPTY" | "PERSON_INACTIVE" | "NO_BACKUP" | "NO_PAYER"`
  - `type Resolution = { ok: true; steps: ResolvedStep[]; self: { approve: boolean; pay: boolean } } | { ok: false; reason: BlockReason; routeName: string; seq: number | null }`
  - `resolveRoute(tx: Tx, route: RouteDef, author: { id: number; teamId: number }, selfHandling: boolean): Promise<Resolution>` — 설정 §5-4 표와 대체 승인·지급·본인 처리 규칙 그대로. 후보는 `qualifiesForSource ∧ id ≠ author` 중 **id 최소**. 승인 단계에 작성자가 박히는 길은 「작성자 아닌 승인 0개 ∧ backup 없음 ∧ 스위치 켜짐」 하나. 설정 오류(`TEAM_LEAD_MISSING`·`PERSON_INACTIVE`·`ROLE_EMPTY`)는 스위치가 켜져도 막힘(설정 §7 ② 2)
  - `readSelfHandling(tx: Tx): Promise<boolean>` — `settings` 줄 없으면 false. 과제 9 전까지는 지금 settings(key, valid_from) 모양을 읽고, 과제 9에서 새 모양으로 바뀐다(함수 시그니처는 그대로)

- [ ] **Step 1: 실패 시험** — 증명표 표를 그대로 시험으로(설정 §10, 스위치 꺼짐):

```ts
describe("c1", () => {
  it("B 외주 → 승인 A(디자인 팀장), 지급 A", ...);          // steps: [{source:"team_lead",actorId:A},{isPay:true,source:"role",actorId:A}]
  it("A 장비 → 팀장 본인 건너뜀, 대체 승인 E, 지급 pay_fallback E", ...);
  it("E 택배 → 승인 A, 지급 A", ...);
  it("E 비활성: A 건은 NO_BACKUP", ...);
  it("E 비활성 + 스위치 켜짐: A 건은 승인·지급 모두 self", ...); // self = {approve:true, pay:true}
});
describe("c2", () => { /* 설정 §10 회사 2 표 여섯 줄 + 반례 ⓐ(H 비활성: G 본인 건 꺼짐 NO_PAYER / 켜짐 지급만 self) ⓑ(Q·F 빠짐: F 120만 NO_BACKUP) */ });
describe("c3", () => { /* 표 세 줄 + 반례(L 비활성, 꺼짐 NO_BACKUP / 켜짐 승인 self·지급 K self) */ });
describe("c4", () => {
  it("스위치 꺼짐 → NO_BACKUP", ...);
  it("스위치 켜짐 → 승인 self · 지급 self", ...);
  it("작성자에게 pay 가 없으면 켜져도 NO_PAYER", ...);
});
it("팀장 없음은 스위치가 켜져도 TEAM_LEAD_MISSING", ...);
it("역할 후보가 여럿이면 id 가장 작은 사람", ...);
it("같은 사람이 두 단계를 맡으면 둘 다 남는다", ...);   // c2 G 건의 F·F
```
- [ ] **Step 2**: `pnpm test:db test/db/resolve.test.ts` → FAIL. (이 과제에서 `buildCompany`의 DB판 구현)
- [ ] **Step 3**: 구현. TS에서 자격을 다시 판정하지 않는다(후보 질의만).
- [ ] **Step 4**: PASS. **Step 5: 커밋** — `feat: resolve approval routes with shared qualification sql`

### Task 6: 낼 수 없는 사람 `submittability`와 막힌 곳 `blockedList`

**Files:**
- Create: `src/flow/blocked.ts`
- Modify: `src/flow/resolve.ts`(`eligibleStepsOf` 추가)
- Test: `test/db/blocked.test.ts`

**Interfaces:**
- Consumes: `resolveRoute`·`loadRoutes`·`othersFor`·`stepQualified`
- Produces:
  - `submittability(tx: Tx): Promise<{ blocked: { userId: number; routeId: number; reason: BlockReason; seq: number | null }[]; selfHandled: { userId: number; routeId: number; approve: boolean; pay: boolean }[] }>` — 활성 + `expense.create` 보유자 전원 × 그 사람 팀으로 고를 수 있는 각 순서(팀 조건 맞음 또는 없음)
  - `eligibleStepsOf(tx: Tx, actorId: number): Promise<Set<string>>` — 원소 글자: `"<routeId>:<version>:<seq>:<teamId|*>"`(① role 소속 → `*`, ② 팀장 → 팀별, ③ person 지정 → `*`) 와 `"self:<routeId>:<version>:approve|pay"`(④ actor가 작성자일 때 `resolveRoute`가 self를 냄). 대상: 보관 안 된 순서 + 진행 중 건(`expenses.status` = submitted/approved)의 `routeSnapshot`
  - `type BlockedList = { a: …submittability.blocked; b: { expenseId: number; seq: number; actorId: number; reason: "INACTIVE" | "NOT_QUALIFIED" }[]; c: { cap: "expense.backup_approve" | "pay"; onlyHolder: number; wouldBlock: number[] }[]; d: { routeId: number }[]; e: { requestId: number; requestedBy: number; createdAt: string }[]; f: { switch: { enabled: boolean; by: number | null; at: string | null }; selfRoutes: …selfHandled; recentSelf: { expenseId: number; at: string }[]; alone: { eventId: number; at: string; kind: string }[] } }`
  - `blockedList(tx: Tx, now: Clock): Promise<BlockedList>` — 저장하지 않고 매번 조회(옛 G4). ⓕ는 최근 30일(`src/time.ts`의 KST 날짜)

- [ ] **Step 1: 실패 시험**: `"c1 E 비활성 → ⓐ에 A, NO_BACKUP"` · `"c1 E 비활성 + 스위치 켜짐 → ⓐ 비고 ⓕ selfRoutes 에 A(승인·지급)"` · `"c2 → ⓒ backup 유일 보유자 없음(Q·F 둘), pay 보유자 G·H"` · `"c2 H 비활성 → ⓒ pay 유일 보유자 G, wouldBlock 에 G 본인"` · `"c2 조건이 같은 순서를 하나 더 두면 ⓓ"` · `"제출 뒤 담당자가 비활성 → ⓑ INACTIVE"`(이 사례는 과제 10 뒤에 실제 제출로 바꿈, 지금은 approval_steps를 직접 넣음) · `"eligibleStepsOf: A팀장이 B팀장이 되면 원소가 는다"` · `"eligibleStepsOf: 능력 없는 역할 R을 받으면 R 단계 원소가 는다"` · `"eligibleStepsOf: 스위치를 켜면 c4 Z에 self 원소 둘"`.
- [ ] **Step 2–4**: `pnpm test:db test/db/blocked.test.ts` FAIL → 구현 → PASS.
- [ ] **Step 5: 커밋** — `feat: find people who cannot submit and blocked steps`

### Task 7: 관리자 쓰기 한 곳 `adminWrite`(잠금·마지막 열쇠·두 사람 규칙·기록·되돌리기)

계획 A의 변경 종류는 첫 화면이 쓰는 것만: `user`·`grant`·`team`·`company`. `role`·`route`·`category`·`tax` 종류는 그 화면(설정 §11 4–6)과 함께 다음 계획에서 같은 파이프라인에 더한다.

**Files:**
- Create: `src/flow/admin.ts`, `src/flow/admin-apply.ts`
- Test: `test/db/admin-write.test.ts`

**Interfaces:**
- Consumes: `capabilitiesOf`·`loginableKeyHolders`(3) · `eligibleStepsOf`·`submittability`(6)
- Produces:
  - `type AdminChange =
    | { kind: "user"; op: "create"; name: string; teamId: number; roleIds: number[] }
    | { kind: "user"; op: "update"; id: number; version: number; name?: string; teamId?: number; active?: boolean }
    | { kind: "grant"; userId: number; version: number; roleIds: number[] }
    | { kind: "team"; op: "create"; name: string; leadUserId: number | null }
    | { kind: "team"; op: "update"; id: number; version: number; name?: string; leadUserId?: number | null }
    | { kind: "team"; op: "delete"; id: number; version: number }
    | { kind: "company"; key: "self_handling"; version: number; value: { enabled: boolean } }
    | { kind: "company"; key: "company_name"; version: number; value: string }`
  - 필요한 능력: user·team → `settings.people`(user create의 `roleIds`가 `[settings.default_role_id]`가 아니면 `settings.roles`도), grant·company → `settings.roles`. 없으면 `FORBIDDEN`.
  - `type AdminPreview = { gains: { userId: number; caps: Capability[] }[]; losses: …; cannotSubmit: …submittability.blocked; stepsToReassign: { expenseId: number; seq: number }[]; teamLeadEmptied: { teamId: number; members: number }[]; selfGrowth: boolean; lastKeyLost: boolean }`
  - `type AdminResult = { status: "saved"; eventId: number; alone: boolean } | { status: "requested"; requestId: number }`
  - `adminWrite(db: Db, actor: Actor, change: AdminChange, now: Clock, reason?: string): Promise<AdminResult>` — 한 트랜잭션: `pg_advisory_xact_lock(ADMIN_LOCK)`(상수 하나) → 능력 → version(다르면 `CONFLICT`) → zod 검증(이름 `trim` 1~50자, 빈 이름 `INVALID_INPUT` 「이름을 적어 주세요.」) → before 계산(actor 능력·`eligibleStepsOf`, 다른 `settings.roles` 활성 보유자 수) → savepoint 안에서 `applyChange` → after 계산 → **마지막 열쇠**(`loginableKeyHolders` 0명 → `LAST_KEY`, 전체 롤백) → **두 사람 규칙**: (민감 능력 증가 ∨ eligible 집합 증가 ∨ 「요청자 말고 활성 `settings.roles` 보유자」가 before ≥1 → after 0) 이고 before에 다른 보유자 ≥1 → savepoint 롤백, `admin_change_requests` pending 한 줄 + `admin_events(kind "request")` → `requested`. 다른 보유자 0명이면 저장하고 `alone = true` → `admin_events` 한 줄(before·after·impact = preview 요약)
  - `previewAdminChange(db: Db, actor: Actor, change: AdminChange, now: Clock): Promise<AdminPreview>` — 같은 계산을 savepoint에서 하고 늘 롤백(저장과 같은 함수 경로)
  - `revertAdminEvent(db: Db, actor: Actor, eventId: number, now: Clock): Promise<AdminResult>` — 그 기록의 before로 `AdminChange`를 만들어 `adminWrite`(같은 검사, 새 기록)
  - `admin-apply.ts`: `applyChange(tx: Tx, change: AdminChange): Promise<{ target: string; before: unknown; after: unknown }>` — version +1. 팀 삭제는 소속 0명 ∧ 순서 조건이 안 가리킬 때만(아니면 `INVALID_INPUT` 「사람이 있는 팀은 지울 수 없어요.」), 같은 팀 이름은 「같은 이름의 팀이 있어요.」, 팀장은 활성인 사람만. grant의 역할은 보관 안 된 것만.

- [ ] **Step 1: 실패 시험** (c1·c2·c3·c4를 `buildCompany`로)

```ts
it("모든 쓰기는 admin_events 한 줄을 남긴다", ...);               // before/after/actor
it("version 이 다르면 CONFLICT, 아무것도 안 바뀜", ...);
it("settings.people 만 가진 사람은 grant 를 못 한다", ...);        // FORBIDDEN
it("혼자 남은 관리자는 자기를 비활성으로 못 돌린다", ...);          // c1 A → LAST_KEY (Review Focus 5)
it("혼자 남은 관리자는 자기 관리자 역할을 못 뺀다", ...);
it("동시에 서로를 비활성으로 돌리면 하나만 된다", ...);            // c2 열쇠 보유자 둘(인사팀장·F)만 남긴 뒤 Promise.allSettled: 하나 saved, 다른 하나 LAST_KEY (Review Focus 1)
it("c2: F 가 자기에게 pay 역할을 주면 requested", ...);            // 민감 능력 증가
it("c2: F 가 자기를 다른 팀 팀장으로 → requested", ...);           // eligible 증가(팀별)
it("c2: F 가 자기에게 능력 없는 승인 역할을 주면 requested", ...);
it("c2: F 가 인사팀장의 관리자 역할을 빼서 혼자 남으면 requested", ...); // 보유자 줄여 혼자 남기
it("c1: E 를 비활성 → A 본인 처리 자격이 늘지만 다른 보유자 0명 → saved, alone=true", ...);
it("c4: Z 가 스위치를 켜면 saved, alone=true, eligible 에 self 둘", ...);
it("c2: F 가 스위치를 켜면(F 본인 건이 self 로 가게 되진 않음) saved, alone=false", ...);
it("c2: H 를 비활성(자기 건 아님) → saved, 두 사람 규칙 안 걸림", ...);
it("미리보기는 아무것도 쓰지 않는다", ...);                        // 표·기록 줄 수 그대로
it("미리보기: c1 E 비활성 → cannotSubmit 에 A NO_BACKUP", ...);
it("되돌리기는 before 로 다시 쓰고 새 기록을 남긴다", ...);
it("이름 경계: 빈 칸·공백만 → INVALID_INPUT, 50자 됨, 51자 거부", ...);
it("id 경계: 0·음수·소수·없는 팀 → INVALID_INPUT", ...);
```
- [ ] **Step 2–4**: `pnpm test:db test/db/admin-write.test.ts` FAIL → 구현 → PASS. 파일이 300줄을 넘으면 `admin-apply.ts`로 더 옮긴다.
- [ ] **Step 5: 커밋** — `feat: guard admin writes with lock, last key and two-person rule`

### Task 8: 권한 증가 요청 승인·거절·만료

**Files:**
- Create: `src/flow/admin-requests.ts`
- Test: `test/db/admin-requests.test.ts`

**Interfaces:**
- Consumes: `adminWrite`(7)
- Produces:
  - `decideRequest(db: Db, actor: Actor, requestId: number, decision: "approve" | "reject", now: Clock, reason?: string): Promise<{ status: "approved" | "rejected" | "expired" }>` — actor는 `settings.roles` 보유 ∧ 요청자 아님(아니면 `FORBIDDEN`). 7일 지남 또는 `baseVersions`가 지금과 다름 → `expired`(아무것도 안 바뀜). 승인 = actor로 같은 `adminWrite`를 다시(승인자 자신의 권한이 늘면 그것도 requested → 이 요청은 `expired`가 아니라 그대로 pending, 결과 `FORBIDDEN`). 기록 `request_decision`
  - `expireOldRequests(tx: Tx, now: Clock): Promise<number>` — `blockedList`가 부르기 전에 호출

- [ ] **Step 1: 실패 시험**: `"다른 관리자가 승인하면 저장되고 요청은 approved"` · `"요청자 본인은 승인 못 함"` · `"요청 뒤 대상이 바뀌면 승인 때 expired"`(Review Focus 3) · `"7일 0초 전은 승인됨, 7일 지나면 expired"`(시계 고정, 경계) · `"거절하면 아무것도 안 바뀌고 rejected"` · `"settings.people 만 가진 사람은 승인 못 함"`.
- [ ] **Step 2–4**: FAIL → 구현 → PASS. **Step 5: 커밋** — `feat: approve or reject privilege-growth requests`

### Task 9: 세금 종류로 옮기기, 설정 표 모양, 처음 설치·복구 명령

옛 세율 키(`vat`·`withholding`·`company_borne`)와 `approval_route`·`allow_self_approval`·`finance_officer_id`가 설정에서 사라지고, 세율 정본은 `tax_kind_versions` 하나가 된다(같은 값 두 벌 방지).

**Files:**
- Create: `src/flow/tax-params.ts`, `src/flow/starter.ts`, `db/admin-cli.ts`
- Modify: `src/money/tax.ts`(`computeTax` 시그니처), `src/flow/amounts.ts`, `src/flow/input.ts`, `src/flow/admin.ts`(install·recover), `db/schema.ts`(settings 새 모양, `expenses.taxRule` 삭제 · `taxKindId`·`categoryId` not null), `db/migrations/*`(다시 만듦), `package.json`(scripts `admin:install`·`admin:recover`)
- Delete: `src/flow/rates.ts`, `src/money/defaults.ts`
- Test: `test/unit/money.test.ts`(R12), `test/unit/flow/tax-params.test.ts`, `test/db/install.test.ts`, 기존 `test/db/flow.test.ts`·`pay.test.ts`(입력 `taxRule` → `taxKindId`)

**Interfaces:**
- Produces:
  - `src/money/tax.ts`: `type TaxParams = { method: "none" } | { method: "vat_added"; rate: Bp; unit; mode } | { method: "withholding"; rate; unit; mode; minimum: Won } | { method: "company_borne"; rate; unit; mode; calc: "gross_up" | "flat"; exemptPerPerson: Won }`; `computeTax(input: { supply: Won; recipients: number }, params: TaxParams): TaxResult`(설정 §9 「computeTax 하나」, 계산식·글자는 지금 그대로)
  - `tax-params.ts`: `parseTaxParams(method: TaxRule, raw: unknown): TaxParams`(지금 `rates.ts` SCHEMAS를 옮김, 실패 → `SETTING_INVALID`) · `rateDateOf(method, { evidenceDate, payDate }): string`(부가세 = 증빙일, 나머지 = 지급일 — 한 곳) · `taxParamsOn(tx: Tx, taxKindId: number, date: string): Promise<{ kind: { id: number; name: string; method: TaxRule }; params: TaxParams; validFrom: string }>`
  - `amounts.ts`: `taxFor(tx, e, payDate)`가 `taxParamsOn(tx, e.taxKindId, rateDateOf(...))`를 쓰고 `inputs`에 종류 id·이름·방식·params·validFrom을 담는다
  - `starter.ts`: `export const STARTER` — 역할 `{ name: "관리자", caps: CAPABILITY_KEYS }`·`{ name: "경영관리", caps: ["expense.create","expense.view_all","expense.view_account","pay","expense.backup_approve"] }`·`{ name: "직원", caps: ["expense.create"] }`; 기본 순서 「기본」: 1 team_lead → 지급 role 경영관리; 세금 종류 5개(설정 §9 값 그대로: 세금 없음 · 부가세 10% 1000·1원·round · 사업소득 3.3% 330·10원·floor·min 0 · 기타소득 8.8% 880·10원·floor·min 0 · 회사 대납 22% 2200·10원·floor·gross_up·면제 50,000), `validFrom: "2000-01-01"`; 비목 「일반」; settings `self_handling {enabled:false}`
  - settings 키(새 모양 `key PK, value, version`): `company_name`·`installed_at`·`self_handling`·`default_role_id`(사람 화면 기본 역할 — 이름으로 찾지 않으려고)
  - `install(db: Db, input: { secret: string; companyName: string; teamName: string; adminName: string }, env: { INSTALL_SECRET?: string }, now: Clock): Promise<{ adminId: number }>` — 비밀값 없음 → `AppError("NOT_FOUND")`, 틀림 → `UNAUTHENTICATED`(`crypto.timingSafeEqual`, 길이가 다르면 같은 길이 더미와 비교 후 거부). 한 트랜잭션: 잠금 → `installed_at` 있으면 `ALREADY_INSTALLED` → 팀·관리자(팀장)·STARTER 전부·`admin_events(kind "setup", actor null)`
  - `recover(db: Db, input: { secret: string; userId: number }, env, now): Promise<void>` — 사람을 활성으로, `settings.roles`·`settings.people`을 모두 가진 보관 안 된 역할(없으면 「복구 관리자」 역할을 10개 능력으로 만듦)을 줌, 기록 `recover`. 두 사람 규칙 예외는 install·recover 둘뿐
  - `db/admin-cli.ts`: `pnpm admin:install --company <이름> --team <이름> --admin <이름>` · `pnpm admin:recover <사람 id>`. 비밀값은 표준 입력으로 받아(`node:readline`, 화면에 안 보임) 환경값 `INSTALL_SECRET`과 비교. `install`이 `installUnchecked(tx, input, now)`를 부른다

- [ ] **Step 1: 실패 시험**
  - money.test.ts: 입력 세율을 `DEFAULT_RATES`가 아니라 글자로(`{ method: "withholding", rate: bp(330), unit: 10, mode: "floor", minimum: won(0) }`) — R12. 경계: 공급가 0·1·MAX_WON, 결과가 MAX_WON 넘으면 `MoneyError`.
  - tax-params.test.ts: `"rate 0·9999 됨, -1·10000·1.5 거부"` · `"unit 은 1·10만"` · `"부가세는 증빙일, 나머지는 지급일"`.
  - install.test.ts: `"설치하면 처음 틀이 모두 들어가고 기록 setup 한 줄"` · `"두 번째는 ALREADY_INSTALLED, 아무것도 안 씀"`(표마다 줄 수 같음) · `"동시에 두 번 → 하나만 성공"` · `"중간 오류면 전부 롤백 후 같은 입력으로 다시 됨"`(미리 이름 「직원」 역할을 넣어 두어 트랜잭션 중간에 unique 위반 → 팀·사람도 없음 확인 → 그 역할을 지우고 다시 설치하면 됨) · `"비밀값이 없으면 NOT_FOUND, 틀리면 UNAUTHENTICATED, 빈 글자 거부"` · `"설치 직후 validateRoutes 문제 없음, submittability 에 관리자 NO_BACKUP"`(설정 §6-1 끝) · `"복구는 비활성 사람을 열쇠 보유자로 되살리고 기록 recover"`.
  - flow.test.ts·pay.test.ts: 세금 입력이 `taxKindId`로 바뀐 뒤 지금 기대 금액 그대로.
- [ ] **Step 2**: `pnpm test && pnpm test:db` → 위 시험 FAIL.
- [ ] **Step 3**: 구현 + 마이그레이션 다시 만들기 + `test/helpers/db.ts`의 `reset()`이 `install` + 시험 사람을 쓰게(과제 10에서 seed와 합침).
- [ ] **Step 4**: `pnpm check && pnpm test && pnpm test:db` PASS.
- [ ] **Step 5: 커밋** — `feat: move tax rates to tax kinds and add install and recover commands`

### Task 10: 지금 지출 흐름을 능력·결재 순서 위로 옮기기(다리)

R9(`finance_officer_id`)·R20(`allow_self_approval`)을 근원에서 지우면 제출이 쓸 결재선이 새 구조여야 하므로, 제출·승인·지급의 판정을 새 함수로 바꾼다. **회차 근거는 `expenses` 임시 칸에 두지 않고, 지출 설계 §3-1·§3-3의 `expense_rounds`(덧붙이기만: 결재 대상 입력, 작성자의 제출 당시 팀, 비목, `route_snapshot`, `tax_inputs`, `self_handling`, `vat_deductibility`)·`expense_round_files`를 여기서 만든다.** `approval_steps`는 (expense_id, round)로 회차를 가리키고 `source_kind`·source id·`actor_id` 칸을 최종 모양으로 둔다. 내면 새 회차를 쓰고, 승인·지급은 `expenses`가 아니라 회차를 읽는다. reassign은 계획 B. 과제 9가 옛 흐름이 읽던 설정을 없애므로 과제 9와 10은 한 커밋으로 했다. DB 트리거는 `0001_guards.sql`: 회차·회차 파일·결재 단계 덧붙이기만, 회차마다 승인 단계 1개 이상, 작성자 담당 단계는 본인 처리뿐, 결정은 단계 담당자만, 지급은 지급 단계 담당자이고 승인 기록이 있을 때만. 구현 파일: `src/flow/{submit,rounds}.ts`(새), 처음 설치는 `src/flow/admin-setup.ts`.

**Files:**
- Modify: `db/schema.ts`(`users.role`·`roleEnum`·`users_one_lead_per_team`·`expenses.payerId`·`approvalSteps.approverRole/approverId` 삭제, `sourceKind`·`actorId` not null, 부분 unique 「(expense_id, round) 지급 단계 하나」), `db/migrations/*`(다시 만듦, `0001_guards.sql`에 불변식 트리거 추가), `src/flow/permissions.ts`, `src/flow/session.ts`, `src/flow/transition.ts`, `src/flow/queries.ts`, `src/flow/pay-many.ts`, `src/flow/evidence.ts`, `db/seed.ts`, `test/helpers/{db,flow}.ts`, 기존 `test/unit/flow/permissions.test.ts`·`test/db/*.test.ts`
- Test: `test/db/bridge.test.ts`

**Interfaces:**
- Consumes: `Actor`·`loadActor`(3) · `chooseRoute`·`loadRoutes`(4) · `resolveRoute`·`stepQualified`·`readSelfHandling`(5)
- Produces:
  - `permissions.ts`: `type Facts = { authorId: number; round: number; current: { stepId: number; actorId: number; qualified: boolean } | null; payStep: { actorId: number; qualified: boolean } | null; approvedInRound: boolean; undoActorId: number | null; paidBy: number | null }` · `can(actor: Actor, action: Action | "view_account", f: Facts): ErrorCode | null` — `allowSelf` 인자 삭제. approve·reject: `f.current?.qualified`(SQL `stepQualified` 값). pay: `f.payStep?.qualified`. cancel_payment: 지급한 사람(지금 `pay`) 또는 작성자 아닌 `expense.manage`. view_account: 설정 §3-5 셋(작성자 · `expense.view_account` · 이번 회차 지급 단계 actor이고 approved/paid이며 지금 `pay`) — R1. 「모든 능력이 `can()` 사례표에 나온다」 시험을 여기 둔다
  - `visibleTo(actor: Actor): SQL | undefined` — `expense.view_all` 또는 `expense.manage` → 전체, 아니면 작성자·이번/지난 회차 단계 actor(R8의 상태·회차 조건은 계획 B)
  - `inboxFor(actor)`·`payQueueFor(actor)` — 둘 다 `stepQualified(..., actor.id)` 한 조각(R3)
  - `buildRoute`·`findTeamLeadOf`·`findAdminIds` 삭제
  - `transition.ts` 제출: `chooseRoute(loadRoutes, { teamId: 작성자 팀, supply, taxKindId, categoryId })` → `resolveRoute(..., readSelfHandling)` → 실패면 `AppError("NO_APPROVER" | "NO_PAYER", "<reason>:<routeName>:<seq>")` → `approval_steps`에 승인 단계 + 지급 단계(`isPay`) 삽입, `expenses`에 3칸 박음
  - `session.ts`: `currentActor`·`setDevUser`가 `loadActor` 하나를 지남(비활성 → `UNAUTHENTICATED`, R19). `requireDevLogin`: `process.env.NODE_ENV === "production"`이면 `DEV_LOGIN`이 켜져 있어도 거부(R10)
  - `0001_guards.sql` 불변식(설정 §7 끝, deferrable constraint trigger): (expense, round)마다 승인 단계 ≥ 1 · actor = 작성자인 승인 단계는 source `self`, `expenses.self_handling` 참, 그 회차 작성자 아닌 승인 단계 0개, 정확히 1개 · actor = 작성자인 지급 단계는 source `self` ∧ `self_handling` 참 · `approval_events.actor_id` = 단계 actor · `payments` 삽입 때 `paid_by` = 지급 단계 actor ∧ (`paid_by` ≠ 작성자 ∨ `self_handling`) ∧ 그 회차 승인 기록 ≥ 1
  - `db/seed.ts`: `installUnchecked(tx, input, now)`(과제 9에서 `install`이 비밀값 확인 뒤 부르는 내부 함수, `admin.ts` export — seed에 비밀값을 두지 않으려고) + 데모 사람 5명(c1 모양, 이름은 「대표」「디자이너1」「경리」 같은 일반 이름) + 데모 지출 몇 건
  - create·submit은 **지금** `expense.create` 보유 확인(설정 §3-1)

- [ ] **Step 1: 실패 시험** (`test/db/bridge.test.ts` + 기존 시험 고침)

```ts
it("c3 직원 건을 내면 결재선 K → 지급 L 이 박힌다", ...);       // approval_steps 두 줄, isPay, source
it("다른 사람이 같은 역할을 얻어도 박힌 담당자는 안 바뀐다", ...);
it("제출 뒤 담당자가 역할을 잃으면 승인은 STEP_NOT_QUALIFIED, 결재함에서도 빠진다", ...);  // can 과 inbox 가 같은 결과(R3)
it("반려 뒤 지난 지급 담당자는 계좌 전체를 못 본다", ...);       // R1
it("expense.manage 만으로는 계좌 전체를 못 본다", ...);
it("c4 스위치 켜짐: Z 본인 승인·본인 지급까지 끝난다", ...);
it("스위치를 끄면 남은 본인 처리 단계가 막힌다", ...);            // Review Focus 4
it("본인 처리 중 맡을 사람이 생기면 본인 처리 단계가 막힌다", ...);
it("DB 불변식: 스위치 꺼진 건에 작성자 승인 단계를 직접 넣으면 커밋 실패", ...);
it("DB 불변식: 지급 단계 actor 아닌 사람의 payments 삽입은 실패", ...);
it("비활성으로 바뀐 사람은 쿠키가 있어도 아무것도 못 한다", ...);  // 행동·목록·상세·계좌·증빙 내려받기·개발 로그인 (Review Focus 2, R19)
it("NODE_ENV=production 이면 DEV_LOGIN=1 이어도 UNAUTHENTICATED", ...); // R10 (vi.stubEnv)
it("NO_APPROVER 오류에 이유·순서 이름·단계 번호가 담긴다", ...);
```
unit permissions.test.ts: `Actor`를 `{ id, caps: new Set([...]) }`로, `"모든 능력이 can() 사례표에 나온다"`(사례표의 능력 집합 ⊇ `SENSITIVE ∪ {"expense.create"}` 중 `can()`이 읽는 것 — `settings.*`는 `canViewAdmin` 사례로).
- [ ] **Step 2**: `pnpm test && pnpm test:db` → FAIL.
- [ ] **Step 3**: 구현. 과제 1의 `eslint-disable` 주석을 지운다. 300줄 넘는 파일이 생기면 제출 부분을 `src/flow/submit.ts`로.
- [ ] **Step 4**: `pnpm check && pnpm test && pnpm test:db` PASS, `grep -rn "finance_officer_id\|allow_self_approval\|approval_route\|\.role\b" src app db test` → 0줄.
- [ ] **Step 5: 커밋** — `feat: run expense flow on capabilities and resolved routes`

### Task 11: 증명표 4회사 통합 시험과 PR A1

**Files:**
- Test: `test/db/proof-companies.test.ts`
- Modify: `docs/DECISIONS.md`(한 줄씩: 능력 10개·두 사람 규칙·혼자 바꿈 기록·settings 모양·회차 근거 임시 자리·설치 명령), `docs/PROGRESS.md`, `docs/FOLLOWUPS.md`

**Interfaces:**
- Consumes: 모든 앞 과제. 시험은 **실제 제출·승인·지급 행동**(`transition`)으로 돈다(과제 5는 `resolveRoute`만 봤음).

- [ ] **Step 1: 시험** — 회사마다 설정 §10 표의 모든 줄을 `submit → approve… → pay`로 끝까지, 승인한 사람 순서와 지급한 사람이 표와 같음을 확인. 반례마다: 스위치 꺼짐 → 제출이 `NO_APPROVER`/`NO_PAYER`, 켜짐 → 본인 처리로 끝까지, 결재란 판정 「actor = 작성자」 참. 두 사람 규칙: c2(보유자 둘) 서로 승인, c1·c3·c4(보유자 하나) alone. 금액 경계: c2 공급가 2,999,999 / 3,000,000 / 29,999,999 / 30,000,000이 고르는 순서.
- [ ] **Step 2**: `pnpm test:db test/db/proof-companies.test.ts` — 과제 5·10이 맞으면 처음부터 PASS할 수 있다. 실패하면 `superpowers:systematic-debugging`으로 근원을 고치고, 시험을 바꿔 맞추지 않는다.
- [ ] **Step 3**: `pnpm check && pnpm test && pnpm test:db` 초록 확인(`superpowers:verification-before-completion`).
- [ ] **Step 4: 커밋** — `test: prove four sample companies end to end`
- [ ] **Step 5: PR A1** — `git push`, draft PR(본문: 부른 스킬·시각, R 처리 목록, 검토 기록 줄). `superpowers:requesting-code-review`로 Codex 독립 검토(최신 모델 이름 확인 후 지정, 추론 medium). 막는 문제 다섯 가지만 고친다. 머지는 사용자.

### Task 12: 디자인 토큰·글꼴·설정 화면 틀

먼저 디자인 점검 스킬(design-gate)를 부른다. 디자인 정본은 `/mnt/project-files/new-repo/design/`(읽기만, 고치지 않음).

**Files:**
- Create: `docs/design/tokens.css`(원본 `tokens.css` 그대로 복사), `docs/design/SYSTEM.md`(README·components.html 규칙을 30줄 안으로: 노랑은 지금 메뉴·주 버튼 하나·고른 줄만, 바탕 연한 살구, 도장·반려 빨강, 하늘색 없음, Pretendard 하나·숫자 고정폭 `font-variant-numeric: tabular-nums`, 표 줄 44px, 해요체, 확인 창 대신 되돌리기), `public/fonts/pretendard/`(원본 `fonts/pretendard/`의 css·woff2·LICENSE만, 약 3.1MB. **`fonts2/`는 복사하지 않음**), `app/globals.css`(tokens.css import + 기본 글자), `app/settings/layout.tsx`(왼쪽/위 메뉴 3개, 지금 메뉴만 노랑), `app/settings/page.tsx`(→ 사람으로 이동), `src/flow/admin-queries.ts`의 `adminNav(actor): { people: boolean; teams: boolean; blocked: boolean }`
- Modify: `app/layout.tsx`(globals.css, `lang="ko"`), `docs/DECISIONS.md`(토큰 정본 한 줄)
- Test: `test/unit/design-tokens.test.ts`, `test/db/admin-nav.test.ts`

**Interfaces:**
- Produces: `adminNav(actor: Actor): { people: boolean; teams: boolean; blocked: boolean }` — 사람·팀 = `settings.people` 또는(사람만) `settings.roles`, 막힌 곳 = `canViewAdmin`. 모두 거짓이면 레이아웃이 `notFound()`(설정 §11 「그 밖은 404」).

- [ ] **Step 1: 실패 시험**: `"tokens.css 에 --raw-yellow:#ffed5c·--raw-red:#c62f3a 가 있고 하늘색(#87ceeb·skyblue·#0ea5e9) 이 없다"`(복사는 Step 3에서 `cmp`로 원본과 같음을 한 번 확인, CI는 내용만 봄) · `"app/ 의 css·tsx 에 tokens.css 밖 색 글자(#xxxxxx)가 없다"` · `"fonts2 가 저장소에 없다"` · admin-nav: `"능력 없는 직원은 세 메뉴 모두 거짓"`·`"settings.tax 만 있으면 막힌 곳만"`.
- [ ] **Step 2–4**: `pnpm test test/unit/design-tokens.test.ts && pnpm test:db test/db/admin-nav.test.ts` FAIL → 구현 → PASS, `CI=true pnpm build` 성공.
- [ ] **Step 5: 커밋** — `feat: add design tokens, pretendard and settings shell`

### Task 13: 화면 「사람」

**Files:**
- Create: `app/settings/people/page.tsx`(목록 표: 이름·팀·역할·재직, 고른 줄 노랑), `app/settings/people/person-form.tsx`(client: 칸 이름·팀(기본 첫 팀)·역할 여러 개(기본 `default_role_id`)·재직, 저장 위 미리보기, 주 버튼 하나 「저장」 또는 자기 권한이 늘면 「승인 요청」, 저장 뒤 5초 「되돌리기」), `app/settings/actions.ts`
- Modify: `src/flow/admin-queries.ts`(`listPeople`·`personDetail`), `src/flow/input.ts`(zod: `personInput`·`grantInput`·`previewInput`)
- Test: `test/db/admin-actions.test.ts`

**Interfaces:**
- Consumes: `adminWrite`·`previewAdminChange`·`revertAdminEvent`(7)
- Produces:
  - `listPeople(tx: Tx, actor: Actor): Promise<{ id: number; name: string; teamName: string; roleNames: string[]; active: boolean; version: number }[]>` (`settings.people` 또는 `settings.roles`)
  - server actions (`app/settings/actions.ts`, `runAction` 패턴 그대로): `savePerson(raw)`·`grantRoles(raw)`·`previewPerson(raw)`·`undoAdmin(raw: { eventId })` → `Result<AdminResult | AdminPreview>`
  - 문구(설정 §11 그대로): 「이름을 적어 주세요.」 「역할과 사람을 관리할 사람이 남지 않아요. 다른 사람에게 먼저 주세요.」 「이 사람이 담당인 진행 중 N건을 넘겨야 해요」 「○○팀 팀장이 비게 돼요」 「○○님이 얻어요: 지급」 「○○님이 지출을 낼 수 없어요」 「다른 관리자의 승인이 필요해요」 「다른 사람이 먼저 바꿨어요. 새로 불러올게요.」

- [ ] **Step 1: 실패 시험**(서버 행동을 쿠키 로그인으로): `"직원은 savePerson 이 FORBIDDEN"` · `"settings.people 만 있으면 역할 칸이 기본 역할일 때만 저장"` · `"미리보기 결과에 얻는 능력이 사람 이름과 함께"` · `"되돌리기 후 기록 두 줄"` · `"입력 경계: userId 0·-1·1.5·'1'·999999999 → INVALID_INPUT"`.
- [ ] **Step 2–4**: FAIL → 구현 → PASS. `pnpm dev`로 375·1280 폭에서 넘침 없음과 주 버튼 하나를 눈으로 먼저 확인(정식 실측은 과제 16).
- [ ] **Step 5: 커밋** — `feat: add people settings screen`

### Task 14: 화면 「팀·팀장」

**Files:**
- Create: `app/settings/teams/page.tsx`, `app/settings/teams/team-form.tsx`
- Modify: `app/settings/actions.ts`(`saveTeam`·`deleteTeam`·`previewTeam`), `src/flow/admin-queries.ts`(`listTeams`), `src/flow/input.ts`(`teamInput`)

**Interfaces:**
- Produces: `listTeams(tx: Tx, actor: Actor): Promise<{ id: number; name: string; leadName: string | null; leadUserId: number | null; members: number; version: number }[]>`; 팀장 고르기는 활성인 사람만, 기본 없음. 문구: 「같은 이름의 팀이 있어요.」 「사람이 있는 팀은 지울 수 없어요.」 「새로 내는 건부터 새 팀장이 결재해요 · 진행 중 N건은 넘겨야 해요」.
- Test: `test/db/admin-actions.test.ts`에 추가

- [ ] **Step 1: 실패 시험**: `"c2 F 가 자기를 영업1 팀장으로 → requested"` · `"c3 팀장 비우기 → 저장, 미리보기에 낼 수 없는 사람 없음(팀장 단계 안 씀)"` · `"c1 디자인 팀장을 비우면 미리보기에 B·C·D 낼 수 없음"` · `"비활성인 사람을 팀장으로 → INVALID_INPUT"` · `"팀 지우기 경계: 소속 0명 됨, 1명 거부"`.
- [ ] **Step 2–4**: FAIL → 구현 → PASS. **Step 5: 커밋** — `feat: add teams and team leads screen`

### Task 15: 화면 「결재가 막힌 곳」(본인 처리 스위치·요청 승인 포함)

**Files:**
- Create: `app/settings/blocked/page.tsx`(맨 위: 「맡을 사람이 없으면 본인이 처리」 켜기/끄기 + 「○○님이 12월 25일에 켰어요」, 그 아래 ⓐ~ⓕ 묶음, 각 줄에서 고칠 화면 링크), `app/settings/blocked/switch.tsx`, `app/settings/blocked/request-row.tsx`
- Modify: `app/settings/actions.ts`(`setSelfHandling`·`previewSelfHandling`·`decideAdminRequest`), `src/flow/input.ts`

**Interfaces:**
- Consumes: `blockedList`(6) · `adminWrite`(company)(7) · `decideRequest`·`expireOldRequests`(8)
- 스위치는 `settings.roles` 보유자만 바꿀 수 있고(그 밖은 읽기만), 미리보기 「켜면 본인 처리로 가는 사람: ○○님(승인·지급)」 · 끌 때 「본인 처리 중인 N건은 다른 사람에게 넘겨야 해요」. ⓕ: 본인 처리로 가는 사람·최근 30일 본인 처리한 건·혼자 바꾼 권한.
- Test: `test/db/admin-actions.test.ts`에 추가

- [ ] **Step 1: 실패 시험**: `"settings.tax 만 있으면 목록은 보이고 스위치는 FORBIDDEN"` · `"c4 Z 가 켜면 alone 기록이 ⓕ 에 보인다"` · `"c2 대기 요청이 ⓔ 에, 다른 관리자가 승인하면 사라진다"` · `"켜기 미리보기에 c1(E 비활성) A 승인·지급"`.
- [ ] **Step 2–4**: FAIL → 구현 → PASS. **Step 5: 커밋** — `feat: add blocked list screen with self-handling switch`

### Task 16: 「사람」 화면 PC 1280·폰 375 캡처(사용자 확인 지점)

**Files:**
- Create: `docs/design/captures/people-1280.png`, `docs/design/captures/people-375.png`
- Modify: `docs/PROGRESS.md`, `docs/FOLLOWUPS.md`

- [ ] **Step 1**: 빈 개발 DB에 `pnpm db:migrate && pnpm db:seed`(과제 10의 데모 회사 5명).
- [ ] **Step 2**: `DEV_LOGIN=1 pnpm dev` 후 데모 대표로 로그인(개발 로그인 행동). 운영 빌드에서는 R10 때문에 개발 로그인이 막히므로 캡처는 개발 서버에서 한다(아래 「모순」 참고).
- [ ] **Step 3**: 새 의존성 없이 이미 있는 크롬으로 캡처: `google-chrome --headless=new --window-size=1280,900 --screenshot=docs/design/captures/people-1280.png http://localhost:3000/settings/people` · `--window-size=375,812`로 폰. 쿠키는 `--user-data-dir`에 미리 로그인한 프로필을 쓴다. 넘침·잘림·노란 주 버튼 1개는 같은 크롬 `--dump-dom`으로 버튼 수를 세고, 폭 실측은 Playwright 승인 뒤 `pnpm e2e`로 옮긴다.
- [ ] **Step 4**: 두 PNG를 사용자에게 보여 주고 **멈춘다**. 사용자 확인 전에는 다음 화면(설정 §11 4–7)을 시작하지 않는다.
- [ ] **Step 5: 커밋·PR A2** — `docs: capture people screen at 1280 and 375`, draft PR(화면 확인 기록 한 줄, 부른 스킬·시각).

---

## 계획 B로 미루는 것

| R·항목 | 남은 것 |
|---|---|
| R8 | 보는 범위의 상태·회차 조건(계획 A는 능력 기준만) |
| R11 | 업로드 한도 상수 한 벌 |
| R13 | `doc_no` |
| R16 | 증빙 쓰기 순서 |
| R18 | 지급 목록 합계 `WonTotal` |
| R20 일부 | reassign(넘겨받기)·`sent_back`, `approval_events`의 from/to 담당자 |
| R21 | 지급 때 예상 금액 확인 |
| 그 밖 | `set_vat_deductibility` 행동(칸은 있고 늘 「미정」) · 뺀 증빙 다시 넣기 · 계좌 증빙 규칙(`is_account_doc` 칸만 있음) · 승인 뒤 `current_seq`를 지급 단계로 · 지급 취소 뒤 `cancel_approval` 규칙 · `expense.manage`의 반려 · `payments`는 취소 칸만 고치게 하는 트리거 |

계획 A에서 근원을 고친 것: **R1**(지급 담당은 회차 지급 단계, view_account 한 곳) · **R2·R17**(`expense_round_files`, 낸 적 있는 파일은 남기고 다음 회차에서만 뺌, 한도는 다음 회차 기준) · **R3**(`stepQualified` 한 조각) · **R4·R15**(회차 제출본) · **R5**(`tax_inputs`에 공급가·값, 다시 셈 시험) · **R6·R14**(금액 칸 한 벌·지급 목록은 회차를 읽음) · **R7**(덧붙이기만 트리거) · **R9**(`finance_officer_id` 삭제, active) · **R10**(운영에서 개발 로그인 거부) · **R12**(시험 세율 글자 고정) · **R19**(세션 active) · **R20 일부**(옛 `allow_self_approval` 삭제, 본인 처리 스위치·승인/지급 분리·행동 때 다시 확인·회차에 사본).

## 사용자 승인 필요

- `@playwright/test`(devDependency): CLAUDE.md §4 화면 확인의 375·768·1280 DOM 실측과 `pnpm e2e`. 승인 전에는 과제 16처럼 이미 있는 크롬으로 캡처만 한다.
- Pretendard 글꼴 파일 약 3.1MB를 `public/fonts/pretendard/`에 넣는 것(의존성은 아니지만 저장소 크기가 는다).

## 설계와 어긋나거나 모순인 곳(실행 전 확인)

1. **범위**: 「제출·승인·지급 다시 잇기는 계획 B」인데, R9·R20을 근원에서 고치면(옛 설정 키 삭제) 제출이 새 결재선을 써야 한다 → 과제 10에서 다시 잇고, 회차 표도 임시 칸 없이 함께 만들었다. 회차의 금액 칸 이름은 설계의 `preview_*` 대신 `payments`와 같은 `vat`·`withholding`·`company_borne`·`payable`·`formula`(한 벌).
2. **settings 모양**: 지출 §3-1은 `(key, valid_from)` PK인데, 세율이 `tax_kind_versions`로 옮겨(설정 §9) 날짜별 값이 필요 없어 `key` PK + `version`으로 바꿨다.
3. **캡처와 R10**: CLAUDE.md §4는 `CI=true` 운영 빌드에서 화면 확인을 하라는데, R10은 운영 빌드에서 개발 로그인을 막는다 → 운영 빌드로는 로그인한 화면을 못 찍는다. 이 계획은 개발 서버로 찍는다. 실제 로그인이 생기면 풀린다.
4. **관리자 쓰기 종류**: 설정 §8은 12종류인데, 계획 A는 첫 화면에 필요한 `user·grant·team·company·setup·recover·request·request_decision`만 만든다. `role·route·category·tax`는 그 화면과 함께.
