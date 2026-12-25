# 계획 B: 지출결의 흐름 서버 마무리 (작성·제출 → 결재 → 지급, 원천징수 포함) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 계획 A가 깐 회차·결재선·자격 조각 위에, 지출 설계 §8에서 남은 근원 고치기(R8·R11·R13·R16·R18·R20 나머지·R21)와 계획 A가 미룬 행동(send_back·reassign·set_vat_deductibility·관리자 반려·증빙 다시 넣기·계좌 증빙)을 서버에서 끝낸다. 화면은 만들지 않는다.

**Architecture:** 상태 전환은 지금처럼 `machine.ts` 표 + `transition()` 한 길. 「지금 차례」는 approved에서도 `current_seq`(지급 단계)로 읽어 결재함·지급 목록·`can()`이 한 칸을 본다. 자격 판정(`stepQualified`)은 SQL 함수 하나로 옮겨 앱 조회와 DB 트리거(reassign·결정 기록)가 같은 정의를 부른다. 보는 범위는 「볼 수 있는 회차」 SQL 조각 하나로 목록·상세·증빙·계좌가 함께 쓴다. 돈 계산은 `src/money/computeTax` 하나, 합계는 상한 없는 `WonTotal`.

**Tech Stack:** Next.js App Router(Server Actions) · TypeScript strict · Drizzle ORM · PostgreSQL · Vitest · zod · pnpm. 새 의존성 없음.

**Spec:** `docs/superpowers/specs/2026-12-25-expense-flow-design.md`(이하 「지출」, §8 R1–R21이 정본) · `docs/superpowers/specs/2026-12-25-admin-settings-design.md`(이하 「설정」, §3-1 능력·§3-5 view_account·§5-5 `stepQualified`·§7 본인 처리) · 앞 계획 `docs/superpowers/plans/2026-12-25-plan-a-settings-foundation.md`의 「계획 B로 미루는 것」 표.

## Global Constraints

- 금액은 정수 원(`Won`, 건별 0~`MAX_WON` = 1,000,000,000,000,000), 세율은 만분율 정수. 부동소수로 돈을 셈하지 않는다. 세금 계산은 `computeTax` 하나(`src/money/tax.ts`).
- 셈한 결과(4칸 + 식)는 회차(`expense_rounds`)와 지급(`payments`)에 저장하고, 조회는 저장값만 읽는다(`amountsOf`). 합계는 저장값을 더하기만 한다.
- 층: `src/money`(순수, DB·시계 import 금지) · `src/flow`(상태·권한·DB) · `app/`(이번 계획에서 손대지 않음 — 화면·색·글꼴·공용 UI 부품 없음). 새 층 없음.
- 세율 기준일: 부가세 = 증빙일, 원천징수·회사 대납 = 지급일(`rateDateOf` 한 곳). 지급 확정은 지급일·세율 기준일이 모두 오늘(KST) 이하일 때만, 지급일은 그 회차 제출일(KST) 이상.
- 결재 단계는 사람 한 명(`approval_steps.actor_id`), 지금 차례 = `round = expenses.round ∧ seq = current_seq`인 행. 담당자는 reassign 기록 INSERT로만 바뀐다.
- 본인 처리는 회차 `self_handling` 참 ∧ 지금 스위치 켜짐 ∧ 지금도 맡을 다른 사람 없음일 때만, 승인·지급을 따로 판정. 표시는 「단계 actor = 작성자」로 읽는다(따로 칸 없음).
- 받는 분은 한 건에 한 곳, 계좌 3칸. 전체 번호는 `revealAccount` 하나로만, `can(view_account)` 통과자만(`expense.manage` 단독은 못 봄).
- 코드는 능력만 본다(역할 이름·id 비교 금지, 지금 린트). `any`·`as unknown as` 금지.
- 마이그레이션은 쌓인 데이터가 없어 D-022대로 `db/migrations/`를 비우고 `0000_init.sql`(drizzle-kit generate) + `0001_guards.sql`(custom, 손글씨)을 **두 파일 모두 새로** 만든다. 개발 DB는 비우고 다시 적용.
- 숫자 입력마다 경계 시험: 0 · 음수 · 아주 큰 수(상한+1, 2^31) · 소수(1.5). 문자열 숫자는 지금 `integer()` 규칙(숫자만, 콤마·지수 거부).
- 오류는 코드로만(`errors.ts`). 이번에 더하는 코드: `AMOUNT_CHANGED` 하나.
- 커밋 제목 영어 접두어(feat/fix/test/docs/chore) + 한국어 본문, 한 커밋 한 의도, 끝에 `Co-Authored-By`·`Claude-Session` 줄. 파일은 경로로 `git add -- <path>`.
- 부를 스킬: 모든 코드 과제 `superpowers:test-driven-development`, 실패는 `superpowers:systematic-debugging`, 커밋·「됐다」 전 `superpowers:verification-before-completion`, PR마다 독립 검토 `superpowers:requesting-code-review`. 하위 에이전트 지시문에도 이 스킬을 적고, model을 적는다(구현·시험 Sonnet, 검토 대체 Opus). PR 본문에 실제로 부른 스킬과 시각(KST).

## PR 나누기 (CLAUDE.md §4·§5) — 마이그레이션 과제를 앞에 모음

| PR | 과제 | 바뀐 것 | 검토 | 머지 |
|---|---|---|---|---|
| **B1** | 1–4 | `db/migrations/`·권한·지급 | CI 초록 + **Codex 독립 검토 1회**(실행 전 최신 모델 이름 확인, 추론 medium, 로그인 안 되면 Opus 대체) | **사용자** |
| **B2** | 5–9 | 권한(보는 범위·증빙·계좌)·지급(예상값 확인) | CI 초록 + **Codex 1회** | **사용자**(권한) |
| **B3** | 10 | `src/money` 합계 타입 + 문서 | CI 초록 + **Codex 1회**(돈) | 세션 가능(CI 초록 + 검토 기록 줄) |

- 마이그레이션을 바꾸는 과제는 1–4뿐이고 모두 B1에 있다. B2·B3는 `db/migrations/`를 건드리지 않는다(바꿔야 하면 멈추고 B1에 되돌려 넣는다).
- 막는 문제는 다섯 가지뿐(돈이 틀림·권한이 샘·데이터를 잃음·주 흐름이 죽음·CI 빨강). 나머지 지적은 `docs/FOLLOWUPS.md` 한 줄.
- PR마다 draft로 열고, `docs/PROGRESS.md` 한 줄(날짜 KST · PR · 실서비스 줄 수 · 시험 줄 수 · 하위 에이전트 토큰 합 또는 「못 잼」), 정한 것은 `docs/DECISIONS.md` 한 줄씩.

## Review Focus

1. **옛 담당자의 승인과 reassign이 동시에 옴** → 하나만 되고 다른 하나는 `CONFLICT`(둘 다 `expenses.version` 잠금을 지남). 시험: 과제 4 `"reassign 과 옛 담당자의 승인이 동시에 오면 하나만 된다"`.
2. **지급 미리보기 뒤 그 건이 send_back·재제출됨** → 옛 예상값(옛 회차)으로 지급하면 아무것도 안 쓰고 `CONFLICT`(version) 또는 `AMOUNT_CHANGED`(회차 다름). 시험: 과제 8 `"미리보기 뒤 회차가 바뀌면 옛 예상값으로는 지급되지 않는다"`.
3. **회수 뒤 다시 내도 번호는 그대로, 지운 초안은 번호를 안 씀** → `doc_no`는 처음 제출 때 한 번. 시험: 과제 2 `"회수·반려 뒤 다시 내도 같은 번호"`.
4. **1회차 지급 담당자가 send_back 뒤 2회차에서 빠짐** → 1회차 제출본·파일만 보고 2회차·지금 고치는 내용·전체 계좌는 못 봄. 시험: 과제 5 `"지난 회차 담당자는 자기 회차만 본다"`.
5. **반려 뒤 10장 중 1장 빼고 새 장 넣은 다음, 뺀 장을 다시 넣음** → 11장째라 `INVALID_INPUT`(file), 아무것도 안 바뀜. 시험: 과제 6 `"뺀 파일을 다시 넣을 때도 10개 한도를 센다"`.

---

## 파일 지도

| 파일 | 이번 계획의 책임 |
|---|---|
| `db/schema.ts`·`db/migrations/{0000_init,0001_guards}.sql` | 과제 1–4만: `current_seq` CHECK · `doc_no` · 기록 종류·from/to · 트리거(결정 기록·payments 취소 칸·reassign·`step_qualified` 함수) |
| `src/flow/machine.ts` | 새 행동 3개(`set_vat_deductibility`·`send_back`·`reassign`)와 표, `approvalState` |
| `src/flow/permissions.ts` | `can()` 새 행동·관리자 반려, `visibleRounds`·`seesCurrent`(보는 범위 한 곳) |
| `src/flow/qualify.ts` | SQL 함수를 부르는 얇은 감싸개(정의는 `0001_guards.sql`) |
| `src/flow/transition.ts`·`submit.ts` | 새 행동, 승인 끝 → 지급 단계 차례, 번호 붙이기, 지급 예상값 확인 |
| `src/flow/doc-no.ts`(새) | `EX-YY-NNNN` 만들기(순수 글자 + 잠금 뒤 다음 번호) |
| `src/flow/pay.ts`(새) | `payPreview`·예상값 비교 `assertExpected`(`pay-many.ts`도 씀) |
| `src/flow/queries.ts`·`evidence.ts`·`input.ts`·`action.ts`·`blocked.ts` | 보는 범위 적용·증빙 슬롯·다시 넣기·쓰는 순서·입력 스키마·서버 행동 |
| `src/money/types.ts` | `WonTotal`·`sumWonTotal`·`wonTotalText` |
| `next.config.ts` | 업로드 상한을 `src/limits.ts`에서 계산(R11) |

---

### Task 1: approved의 지금 차례 = 지급 단계 (`current_seq`) — 마이그레이션 · Codex

지출 §3-2 「approved에서는 지급 단계」. 지금은 `expenses_seq_only_submitted` CHECK와 `transition.ts`가 마지막 승인 때 `current_seq = null`로 둔다 → 지급 목록이 `is_pay`로 따로 찾아 「지금 차례」 정의가 둘이다(R3 근원).

**Files:**
- Modify: `db/schema.ts`(CHECK 이름·식 `expenses_seq_in_flight`: `(status in ('submitted','approved')) = (current_seq is not null)`), `db/migrations/*`(다시 만듦), `src/flow/transition.ts`, `src/flow/machine.ts`, `src/flow/permissions.ts`, `test/helpers/admin.ts`(직접 넣는 `currentSeq`)
- Test: `test/db/flow.test.ts`, `test/db/constraints.test.ts`, `test/unit/flow/machine.test.ts`

**Interfaces:**
- Produces:
  - `approve` 마지막 승인: `patch = { currentSeq: <그 회차 지급 단계 seq> }`, status `approved`. `cancel_payment`: status `approved`, `currentSeq` = 지급 단계 seq(그대로). `pay`·`send_back`(과제 3)·`reject`·`withdraw`: `currentSeq: null`.
  - `approvalState(expense, steps, events)` 반환에 `current`는 submitted·approved 모두 `current_seq` 행. `payStep`은 approved·paid에서 지급 단계(계좌 보기용으로 유지). `undo`는 지금처럼(approved면 마지막 승인 단계).
  - `permissions.ts`: `currentTurn(actor: Actor, kind: "approve" | "pay"): SQL` 하나 — `status = (kind === "pay" ? 'approved' : 'submitted') ∧ step.seq = expenses.current_seq ∧ actor_id = me ∧ stepQualified`. `inboxFor = currentTurn(a, "approve")`, `payQueueFor = currentTurn(a, "pay")`.

- [ ] **Step 1: 실패 시험**
```ts
it("마지막 승인 뒤 current_seq 는 지급 단계", ...)        // expect(e.currentSeq).toBe(payStep.seq); status "approved"
it("지급 취소 뒤 current_seq 는 다시 지급 단계", ...)
it("approved 인데 current_seq 가 null 이면 DB 가 거부", ...) // constraints: update … set current_seq = null → reject "expenses_seq_in_flight"
it("draft·rejected·paid 에 current_seq 가 있으면 DB 가 거부", ...)
it("지급 목록과 can(pay) 가 같은 건을 고른다", ...)        // payQueue ids == ids where can(pay) === null, 지급 담당 역할 잃기 전후
```
- [ ] **Step 2**: `pnpm test:db test/db/flow.test.ts test/db/constraints.test.ts` → FAIL(CHECK 이름 없음·currentSeq null).
- [ ] **Step 3**: schema CHECK 교체 → `rm -r db/migrations && pnpm db:generate --name=init && pnpm drizzle-kit generate --custom --name=guards` 후 지금 `0001_guards.sql` 내용을 그대로 옮겨 적음 → transition·machine·permissions 고침.
- [ ] **Step 4**: `pnpm check && pnpm test && pnpm test:db` PASS.
- [ ] **Step 5: 커밋** — `fix: keep the pay step as the current turn after approval`

### Task 2: 문서 번호 `doc_no` (R13) — 마이그레이션

**Files:**
- Create: `src/flow/doc-no.ts`
- Modify: `db/schema.ts`(`expenses.docNo text unique null`, CHECK `expenses_doc_no_with_round`: `(round > 0) = (doc_no is not null)`), `db/migrations/*`, `src/flow/submit.ts`, `src/flow/lock.ts`(잠금 번호 `DOC_NO_LOCK = 4_201_002`)
- Test: `test/unit/flow/doc-no.test.ts`, `test/db/doc-no.test.ts`

**Interfaces:**
- Produces:
  - `docNoText(yearKst: number, seq: number): string` — `EX-${yy}-${seq를 4자리 0 채움}`, `yy = year % 100` 2자리. seq는 1 이상 정수, 10000 이상이면 자리를 늘린다([사용자 확인] 1).
  - `nextDocNo(tx: Tx, clock: Clock): Promise<string>` — `pg_advisory_xact_lock(DOC_NO_LOCK)` 뒤 `max((substring(doc_no from 7))::int)` where `doc_no like 'EX-YY-%'` + 1. 새 표를 만들지 않는다.
  - `prepareSubmit`: `e.round === 0`일 때만 `patch.docNo = await nextDocNo(tx, clock)`. 이후 제출은 그대로.

- [ ] **Step 1: 실패 시험**
```ts
// unit
it.each([[2026, 1, "EX-26-0001"], [2026, 9999, "EX-26-9999"], [2026, 10000, "EX-26-10000"], [2100, 7, "EX-00-0007"]])(...)
it.each([0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1])("seq %p 는 거부", (s) => expect(() => docNoText(2026, s)).toThrow());
// db
it("처음 제출 때 EX-26-0001, 다음 건 EX-26-0002", ...)
it("회수·반려 뒤 다시 내도 같은 번호", ...)                        // Review Focus 3
it("한 번도 안 낸 초안을 지워도 번호가 비지 않는다", ...)
it("KST 1월 1일 0시(UTC 12/31 15:00)부터 새 해 번호", ...)        // clock 2026-12-31T15:00:00Z → EX-27-0001
it("동시에 다섯 건을 내도 번호가 겹치지 않는다", ...)              // Promise.all, Set size 5
it("round 0 인데 doc_no 가 있거나 round>0 인데 없으면 DB 가 거부", ...)
it("9999 다음은 EX-26-10000 이고 그다음 번호도 맞다", ...)        // 미리 EX-26-9999 줄을 넣어 둠
```
- [ ] **Step 2**: `pnpm test test/unit/flow/doc-no.test.ts && pnpm test:db test/db/doc-no.test.ts` → FAIL.
- [ ] **Step 3**: 구현 + 마이그레이션 두 파일 다시 만듦.
- [ ] **Step 4**: `pnpm check && pnpm test && pnpm test:db` PASS.
- [ ] **Step 5: 커밋** — `feat: number expenses on first submit`

### Task 3: 결정 기록 넓히기 — send_back · 관리자 반려 · 지급 취소 뒤 승인 취소 막기 · payments 취소 칸만 — 마이그레이션 · 권한 · 지급 · Codex

**Files:**
- Modify: `db/schema.ts`(`EVENT_KINDS`에 `sent_back`·`reassign`, `approvalEvents.fromActorId`·`toActorId` FK users null, CHECK `approval_events_reassign_pair`: `(kind = 'reassign') = (from_actor_id is not null and to_actor_id is not null)` 그리고 reassign 아니면 둘 다 null), `db/migrations/0001_guards.sql`, `src/flow/machine.ts`, `src/flow/permissions.ts`, `src/flow/transition.ts`, `src/flow/input.ts`, `src/flow/action.ts`
- Test: `test/db/flow.test.ts`, `test/db/pay.test.ts`(62–74행 「취소 뒤 cancel_approval로 정정」 → send_back으로), `test/db/review-guards.test.ts`, `test/unit/flow/permissions.test.ts`

**Interfaces:**
- Produces:
  - `machine.ts`: `ACTIONS` += `"send_back"`; `TRANSITIONS.approved.send_back = { next: "rejected" }`.
  - `Facts` += `payRowInRound: boolean`(그 회차 payments 줄이 취소된 것까지 하나라도 있음).
  - `can()`:
    - `reject`: `turn(actor, f.current)`(kind approve) **또는** (`expense.manage` ∧ 작성자 아님 — [사용자 확인] 2).
    - `send_back`: (`f.current.isPay` ∧ `turn(...)`) 또는 (`expense.manage` ∧ 작성자 아님 — [사용자 확인] 2).
    - `cancel_approval`: 지금 규칙 ∧ (status approved이면 `!f.payRowInRound`).
  - `transition`: `send_back` — 사유 필수(`input.reason`, 없으면 `COMMENT_REQUIRED`/`reason`), 이벤트 `sent_back`을 지급 단계에, `currentSeq: null`. 관리자 반려 — 이벤트 `rejected`를 지금 단계에, actor = 관리자.
  - `input.ts`: `sendBackInput = refInput.extend({ reason: z.string().trim().max(1000) })`; `action.ts`: `sendBackAction`.
  - `0001_guards.sql`:
    - `check_decision_actor` 고침: `approved`·`cancelled` → 단계 actor만(지금처럼) · `rejected` → 단계 actor 또는 `user_capabilities`에 `expense.manage` · `sent_back` → 지급 단계이고 (단계 actor 또는 `expense.manage`) · `reassign` → 과제 4.
    - `payments_cancel_only`(BEFORE UPDATE): `cancelled_at·cancelled_by·cancel_reason` 말고 다른 칸이 바뀌거나, 이미 취소된 줄을 다시 고치면 raise `payments only allow cancelling once`. DELETE는 `deny_change()`.

- [ ] **Step 1: 실패 시험**
```ts
it("승인 뒤 지급 담당자가 사유를 적어 돌려보내면 rejected, 작성자가 고쳐 2회차로 낸다", ...) // events kinds [..., "sent_back"], round 2 새 단계
it("send_back 사유가 비면 COMMENT_REQUIRED", ...)
it("expense.manage(작성자 아님)는 막힌 건을 반려·돌려보낼 수 있다", ...)
it("expense.manage 라도 자기 건은 반려·돌려보내기를 못 한다", ...)  // FORBIDDEN ([사용자 확인] 2 기본값)
it("지급 취소 뒤에는 승인 취소가 안 되고 send_back 은 된다", ...)  // cancel_approval → FORBIDDEN
it("결정 기록: 관리자 아닌 남이 rejected 를 넣으면 DB 가 거부", ...)
it("결정 기록: 승인 단계에 sent_back 을 넣으면 DB 가 거부", ...)
it("reassign 이 아닌 기록에 from/to 가 있으면 DB 가 거부", ...)
it("payments: 금액·지급자 칸 UPDATE 는 거부, 취소 세 칸은 한 번만", ...)
it("payments 줄은 지울 수 없다", ...)
```
unit permissions: 사례표에 `send_back`·관리자 `reject` 줄, `cancel_approval` + `payRowInRound` 줄.
- [ ] **Step 2**: `pnpm test && pnpm test:db` → 위 시험 FAIL.
- [ ] **Step 3**: 구현 + 마이그레이션 두 파일 다시 만듦.
- [ ] **Step 4**: `pnpm check && pnpm test && pnpm test:db` PASS.
- [ ] **Step 5: 커밋** — `feat: add send back, manager reject and payment cancel guard`

### Task 4: 담당 바꾸기 `reassign`과 자격 정의를 SQL 함수 하나로 — 마이그레이션 · 권한 · Codex

지출 §4-5: actor_id는 reassign 기록 INSERT 트리거만 바꾸고, 트리거도 `stepQualified`와 **같은 정의**로 받는 사람을 확인한다. 지금 정의는 TS가 만드는 SQL 조각(`qualify.ts`)이라 트리거가 부를 수 없다 → 정의를 `0001_guards.sql`의 SQL 함수로 옮기고 `qualify.ts`는 그 함수를 부르는 감싸개가 된다(`user_capabilities`와 같은 방식). 동작은 바뀌지 않으므로 계획 A의 `resolve`·`blocked`·`bridge`·`proof-companies` 시험이 그대로 초록이어야 한다.

**Files:**
- Modify: `db/migrations/0001_guards.sql`, `db/schema.ts`(필요 없으면 그대로), `src/flow/qualify.ts`, `src/flow/machine.ts`, `src/flow/permissions.ts`, `src/flow/transition.ts`, `src/flow/input.ts`, `src/flow/action.ts`, `src/flow/blocked.ts`(ⓑ 줄에 넘겨받을 수 있는 사람 수)
- Test: `test/db/reassign.test.ts`(새), 기존 `test/db/{resolve,blocked,bridge,proof-companies}.test.ts`(바꾸지 않고 통과)

**Interfaces:**
- Produces (SQL 함수, `0001_guards.sql`):
  - `source_holds(user_id int, kind source_kind, team_id int, role_id int, person_id int) returns boolean` — 지금 `sourceHolds` 그대로.
  - `others_for(kind text, author_id int, team_id int, snapshot jsonb) returns setof int` — 지금 `othersFor` 그대로.
  - `self_switch_on() returns boolean`.
  - `step_qualified(step_id int, user_id int, as_receiver boolean default false) returns boolean` — 설정 §5-5 표 전체. 작성자 아닌 승인 단계: 원래 출처 자격 ∨ (source `self` ∧ `others_for` 안) ∨ ((그 단계에 reassign 기록이 있음 ∨ `as_receiver`) ∧ `expense.backup_approve`). 지급: 활성 ∧ `pay`. 작성자: 지금 「작성자 본인이 담당」 줄.
  - `apply_reassign()` BEFORE INSERT on approval_events (kind = 'reassign'): 쓰는 사람이 `expense.manage` · 단계가 그 지출결의의 지금 차례 · `from_actor_id` = 지금 actor · `step_qualified(step, to, true)` · to ≠ from — 하나라도 아니면 raise. 통과하면 `update approval_steps set actor_id = to`.
  - `approval_steps_append_only` 고침: DELETE는 늘 거부, UPDATE는 `pg_trigger_depth() > 1`이고 `actor_id` 말고 바뀐 칸이 없을 때만 허용.
- Produces (TS):
  - `qualify.ts`: `qualifiesForSource`·`othersFor`·`stepQualified(step, submitted, e, userId)` 시그니처 유지, 몸통은 SQL 함수 호출(`stepQualified`는 `step_qualified(${step.id}, ${userId})`).
  - `machine.ts`: `ACTIONS` += `"reassign"`; `submitted.reassign = { next: "submitted" }`, `approved.reassign = { next: "approved" }`.
  - `can("reassign")`: `expense.manage` ∧ 작성자 아님([사용자 확인] 2) ∧ `f.current` 있음.
  - `input.ts`: `reassignInput = refInput.extend({ toUserId: id })`; `TransitionInput.toUserId?: number`; `action.ts`: `reassignAction`.
  - `transition` reassign: 받는 사람을 `step_qualified(current, to, true)`로 먼저 읽어 거짓이면 `AppError("STEP_NOT_QUALIFIED", "toUserId")`(트리거는 같은 함수로 결과 확인). 이벤트 `{ kind: "reassign", actorId: 관리자, fromActorId, toActorId }`. `patch = {}`(version만 +1).
  - `blockedList().b` 줄에 `receivers: number[]`(`step_qualified(step, u, true)`인 활성 사용자, 화면이 reassign 후보로 씀).

- [ ] **Step 1: 실패 시험** (`test/db/reassign.test.ts`)
```ts
it("담당자가 비활성이 된 승인 단계를 대체 승인자에게 넘기면 그 사람이 승인할 수 있다", ...) // steps actorId 바뀜, events [{kind:"reassign", fromActorId:A, toActorId:E}]
it("지급 단계는 pay 가진 작성자 아닌 사람에게만 넘긴다", ...)          // pay 없는 사람 → STEP_NOT_QUALIFIED/toUserId
it("작성자에게는 스위치 켜짐·맡을 다른 사람 없음일 때만 넘긴다", ...)   // 꺼짐 → STEP_NOT_QUALIFIED, 켜짐+다른 pay 보유자 0 → 됨
it("넘겨받은 승인자는 backup_approve 를 잃으면 STEP_NOT_QUALIFIED", ...)
it("expense.manage 가 없으면 FORBIDDEN, 작성자인 관리자도 FORBIDDEN", ...)
it("reassign 과 옛 담당자의 승인이 동시에 오면 하나만 된다", ...)       // Review Focus 1: 하나 ok, 하나 CONFLICT
it("approval_steps 를 직접 UPDATE·DELETE 하면 DB 가 거부", ...)
it("옛 from 으로 reassign 기록을 직접 넣으면 DB 가 거부", ...)        // 지출 §3-6 Codex r2 N1
it("자격 없는 사람에게 넘기는 기록을 직접 넣으면 DB 가 거부", ...)
it("넘긴 뒤 결재함·can(approve) 이 새 담당자에서 같고 옛 담당자에서 빠진다", ...)
it.each([0, -1, 2_147_483_648, 1.5, "1,000"])("toUserId %p 는 INVALID_INPUT", ...) // reassignAction
```
- [ ] **Step 2**: `pnpm test:db test/db/reassign.test.ts` → FAIL.
- [ ] **Step 3**: SQL 함수로 옮김(먼저 옮기고 계획 A 시험 전체가 초록인지 확인한 뒤 reassign을 더한다 — 커밋은 하나) + 마이그레이션 두 파일 다시 만듦.
- [ ] **Step 4**: `pnpm check && pnpm test && pnpm test:db` PASS.
- [ ] **Step 5: 커밋** — `feat: reassign the current step through one qualification function`
- [ ] **Step 6: PR B1** — `docs/DECISIONS.md`(D-032 approved 차례 = 지급 단계 · D-033 번호 `EX-YY-NNNN` 처음 제출 · D-034 send_back·관리자 반려 · D-035 자격 정의는 SQL 함수 `step_qualified` 하나 · D-036 reassign은 기록 INSERT 트리거만), `docs/PROGRESS.md` 한 줄. `git push` → draft PR(본문: 부른 스킬·시각, R13·R20 처리, 마이그레이션이라 사용자 머지). `superpowers:requesting-code-review`로 Codex 1회(최신 모델 이름 확인 후 지정, medium; 안 되면 Opus). 막는 문제만 고치고 고친 부분만 다시 확인.

### Task 5: 보는 범위의 상태·회차 조건 (R8) — 권한 · Codex

지출 §4-4. 「볼 수 있는 회차」를 SQL 조각 하나로 정하고, 목록·상세·404·계좌·증빙(과제 6)이 모두 그것을 쓴다.

**Files:**
- Modify: `src/flow/permissions.ts`, `src/flow/transition.ts`(`loadExpense`), `src/flow/queries.ts`
- Test: `test/db/access.test.ts`(보는 범위 사례 추가), `test/db/pay.test.ts`

**Interfaces:**
- Produces:
  - `seesCurrent(actor: Actor, authorId: number): boolean` — 작성자 ∨ `expense.manage`. 지금 고치는 내용을 보는 유일한 판정.
  - `visibleRounds(actor: Actor): SQL` — `expense_rounds` 행 조건: 작성자 ∨ `expense.manage` ∨ `expense.view_all` ∨ 그 (expense, round)에 actor인 단계가 있음(지금 actor 기준 + reassign 기록의 from 담당자 — 참여한 회차).
  - `visibleTo(actor): SQL` = `author ∨ manage ∨ exists(visibleRounds)`(한 번도 안 낸 초안은 작성자·manage만).
  - `loadExpense` 반환에 `view: { current: boolean; rounds: number[] }`. `getExpense`는 `view.current`가 거짓이면 윗단 내용을 **볼 수 있는 마지막 회차 제출본**으로 채우고, `rounds`·`steps`·`events`·`payments`·`roundFiles`를 `view.rounds`로 거른다. `listExpenses`도 같은 규칙(작성자·manage 아니면 볼 수 있는 마지막 회차 내용).
  - `revealAccount(tx, actor, expenseId, round?: number)` — `round` 없으면: `view.current`이고 작성자이고 편집 가능 상태 → 지금 내용, 아니면 지금 회차. 고른 회차가 `view.rounds` 밖이면 `NOT_FOUND`. 그다음 `can(view_account)`(설정 §3-5 그대로; manage 단독 거부).
  - `revealAccountInput = expenseRefInput.extend({ round: integer(1, 2_147_483_647).optional() })`.

- [ ] **Step 1: 실패 시험**
```ts
it("한 번도 안 낸 초안은 작성자와 expense.manage 만 본다", ...)        // view_all → NOT_FOUND
it("expense.view_all 은 제출본만 보고 반려 뒤 고친 내용은 못 본다", ...) // getExpense.title == round1.title (수정 전)
it("지난 회차 담당자는 자기 회차만 본다", ...)                         // Review Focus 4: rounds=[1], steps round 2 없음
it("넘겨준 담당자도 자기가 참여한 회차는 계속 본다", ...)
it("expense.manage 는 지금 내용과 모든 회차를 보지만 계좌 전체는 못 본다", ...)
it("view_account 보유자는 볼 수 있는 회차의 계좌만, 고치는 중인 계좌는 작성자만", ...)
it("볼 수 없는 회차 번호로 계좌를 부르면 NOT_FOUND", ...)
it.each([0, -1, 2_147_483_648, 1.5])("계좌 round %p 는 INVALID_INPUT", ...)
it("목록과 상세가 같은 범위(목록에 있는 id 만 상세가 열린다)", ...)
```
- [ ] **Step 2**: `pnpm test:db test/db/access.test.ts test/db/pay.test.ts` → FAIL.
- [ ] **Step 3**: 구현. 회차 거르기는 `visibleRounds` 한 조각만(같은 조건을 TS로 다시 쓰지 않음).
- [ ] **Step 4**: PASS + `pnpm check`.
- [ ] **Step 5: 커밋** — `fix: limit what each viewer sees to rounds and current content`

### Task 6: 증빙 — 계좌 증빙 · 다시 넣기 · 쓰는 순서(R16) · 업로드 상한 한 벌(R11) — 권한 · Codex

**Files:**
- Modify: `src/flow/evidence.ts`, `src/flow/transition.ts`(attach), `src/flow/input.ts`, `src/flow/action.ts`, `next.config.ts`, `src/limits.ts`(`EVIDENCE_BODY_LIMIT_MB`)
- Test: `test/db/evidence.test.ts`, `test/unit/repo-guards.test.ts`

**Interfaces:**
- Produces:
  - `attachInput` += `slot: z.enum(["receipt", "account"])`(기본 없음, 필수) → `isAccountDoc = slot === "account"`. 올린 뒤 바꾸는 길은 없다.
  - 다시 넣기: `reattachInput = refInput.extend({ fileId: id })`, `TransitionInput.reattachFileId?: number`, 행동은 지금 `attach`(새 행동 아님). 그 지출결의 파일이고 `inNextRound = false`일 때만 true로, 아니면 `NOT_FOUND`. 한도는 새 파일과 같은 셈(`inNextRound` 수 ≥ `EVIDENCE_MAX_FILES` → `INVALID_INPUT`/`file`).
  - `readEvidence(db, actor, fileId)`: 작성자 → 모든 파일 · `expense.manage` → 제출된 회차에 든 파일 · 그 밖 → `visibleRounds` 안 회차에 든 파일. 아니면 `NOT_FOUND`. `isAccountDoc`이면 그 파일이 든 회차(작성자는 지금 내용)에 대해 `can(view_account)`도 참이어야(아니면 `FORBIDDEN`).
  - `getExpense.evidence`의 계좌 증빙은 `can(view_account)`가 거짓인 사람에게 `fileName` 대신 `null`, `isAccountDoc: true`만.
  - `commit()`: 트랜잭션 콜백이 끝까지 돌았는지 표시하고, 오류가 **콜백 안에서** 났을 때만(롤백 확실) 새로 쓴 저장물을 지운다. 콜백이 끝난 뒤(커밋 중) 오류는 지우지 않고 `console.error`만.
  - `src/limits.ts`: `EVIDENCE_BODY_LIMIT_MB = Math.ceil(EVIDENCE_MAX_BYTES / 1024 / 1024) + 1`; `next.config.ts`는 그것으로 `${n}mb`.

- [ ] **Step 1: 실패 시험**
```ts
it("통장 사본 칸으로 올린 파일만 계좌 증빙", ...)              // slot account → isAccountDoc true, receipt → false
it("결재자는 계좌 증빙을 못 내려받고 이름도 못 본다", ...)       // FORBIDDEN, evidence[i].fileName null
it("지급 단계 담당자는 approved 에서 계좌 증빙을 내려받는다", ...)
it("expense.manage 는 아직 안 낸 파일을 못 내려받는다", ...)     // NOT_FOUND
it("뺀 파일을 다시 넣으면 다음 회차에 들어간다", ...)
it("뺀 파일을 다시 넣을 때도 10개 한도를 센다", ...)            // Review Focus 5
it("남의 파일·이미 들어 있는 파일은 다시 넣을 수 없다", ...)    // NOT_FOUND
it.each([0, -1, 2_147_483_648, 1.5])("reattach fileId %p 는 INVALID_INPUT", ...)
it("slot 이 없거나 다른 글자면 INVALID_INPUT", ...)
it("콜백 안 오류면 저장물을 지운다", ...)
it("커밋 단계 오류면 저장물을 남긴다", ...)                    // db.transaction 을 콜백 실행 뒤 throw 하도록 감싼 가짜 Db
// unit repo-guards
it("업로드 본문 상한은 limits.ts 에서 계산한다", ...)          // next.config 의 bodySizeLimit === `${EVIDENCE_BODY_LIMIT_MB}mb`, 글자 "11mb" 없음
```
- [ ] **Step 2**: `pnpm test test/unit/repo-guards.test.ts && pnpm test:db test/db/evidence.test.ts` → FAIL.
- [ ] **Step 3**: 구현.
- [ ] **Step 4**: PASS + `pnpm check`.
- [ ] **Step 5: 커밋** — `feat: account evidence slot, re-adding files and safe upload cleanup`

### Task 7: 부가세 공제 구분 `set_vat_deductibility` — 권한 · Codex

**Files:**
- Modify: `src/flow/machine.ts`, `src/flow/permissions.ts`, `src/flow/transition.ts`, `src/flow/input.ts`, `src/flow/action.ts`
- Test: `test/db/flow.test.ts`, `test/unit/flow/permissions.test.ts`

**Interfaces:**
- Produces:
  - `ACTIONS` += `"set_vat_deductibility"`; `draft`·`rejected`에 `{ next: <그대로> }`.
  - `can`: 작성자 ∨ `expense.manage`.
  - `vatInput = refInput.extend({ value: z.enum(VAT_DEDUCTIBILITY) })`; `TransitionInput.vatDeductibility?`; `patch = { vatDeductibility }`만(다른 칸 안 바꿈).

- [ ] **Step 1: 실패 시험**
```ts
it("작성자와 expense.manage 는 초안·반려에서 공제 구분을 바꾼다", ...)
it("view_all·결재자는 FORBIDDEN, 제출 중이면 INVALID_STATE", ...)
it("이미 낸 회차의 공제 구분은 그대로, 다음 제출에 새 값", ...)   // round1.vatDeductibility "undetermined", round2 "deductible"
it("없는 값이면 INVALID_INPUT", ...)                               // "maybe", "", 1
```
- [ ] **Step 2–4**: `pnpm test && pnpm test:db` FAIL → 구현 → PASS + `pnpm check`.
- [ ] **Step 5: 커밋** — `feat: let the author or manager set vat deductibility`

### Task 8: 지급 예상값 확인과 `payPreview` (R21) — 지급 · 돈 · Codex

지출 §5-2. 지급은 담당자가 본 예상값 묶음과 서버가 지급 트랜잭션 안에서 다시 셈한 값이 **모두** 같을 때만.

**Files:**
- Create: `src/flow/pay.ts`
- Modify: `src/flow/transition.ts`(pay), `src/flow/pay-many.ts`, `src/flow/input.ts`, `src/flow/action.ts`, `src/flow/errors.ts`(`AMOUNT_CHANGED`)
- Test: `test/db/pay.test.ts`, `test/unit/flow/input.test.ts`

**Interfaces:**
- Produces:
  - `type Expected = { round: number; payDate: string; taxKindId: number; validFrom: string; vat: Won; withholding: Won; companyBorne: Won; payable: Won }`
  - `expectedInput` zod: 4칸 `integer(0, MAX_WON).transform(won)`, `round`·`taxKindId` `integer(1, 2_147_483_647)`, 날짜 `z.iso.date()`.
  - `payInput = refInput.extend({ payDate, expected: expectedInput })`; `payManyInput.items[]` = `refInput.extend({ expected: expectedInput })`(최대 `LIST_ROW_LIMIT`).
  - `assertExpected(expected: Expected, actual: { round: number; payDate: string; taxKindId: number; validFrom: string } & TaxResult): void` — 하나라도 다르면 `AppError("AMOUNT_CHANGED")`(식 글자는 비교하지 않음).
  - `transition(pay)`: 지금 순서(지급일·세율 기준일 확인 → `taxFor`) 뒤 `assertExpected`, 그다음 payments 쓰기.
  - `payPreview(tx: Tx, who: Actor, clock: Clock, { expenseIds, payDate }: { expenseIds: number[]; payDate: string }): Promise<PreviewItem[]>` — `PreviewItem = { expenseId: number; ok: true; version: number; expected: Expected; submitted: TaxResult; diff: Record<"vat" | "withholding" | "companyBorne" | "payable", number>; formula: string; payableNow: boolean; blockedBy: ErrorCode | null } | { expenseId: number; ok: false; code: ErrorCode }`. 건마다 `loadExpense` + `can(pay)`(아니면 `ok:false`), 같은 `taxFor`로 셈(저장 안 함). `payableNow`는 지급일·세율 기준일 ≤ 오늘이고 지급일 ≥ 제출일, 아니면 `blockedBy` `TAX_DATE_IN_FUTURE`·`INVALID_INPUT`. `diff = 지급일 값 − 회차 저장값`(둘 다 안전 정수라 number).
  - `payManyInput`/`payPreviewInput.expenseIds`: 1~`LIST_ROW_LIMIT`개.
  - `PayResult` 성공 줄에 확정 `payable: Won`을 더한다(성공 합계는 과제 10에서 `sumWonTotal`로).

- [ ] **Step 1: 실패 시험**
```ts
it("미리보기 값 그대로 보내면 지급되고 확정값이 미리보기와 같다", ...)
it("회사 대납액만 달라도 AMOUNT_CHANGED 이고 아무것도 안 쓴다", ...)   // expected.companyBorne + 1, payable 같음
it("세금 종류 버전(validFrom)이 다르면 AMOUNT_CHANGED", ...)
it("미리보기 뒤 회차가 바뀌면 옛 예상값으로는 지급되지 않는다", ...)  // Review Focus 2
it("증빙일이 미래인 부가세 건은 미리보기만 되고 지급은 TAX_DATE_IN_FUTURE", ...)
it("지급일 세율이 회차 때와 다르면 미리보기 diff 에 차이와 식이 나온다", ...) // 원천징수 3.3%→새 버전
it("여러 건 지급: 한 건 AMOUNT_CHANGED 여도 나머지는 지급된다", ...)
it("내 지급 차례가 아닌 건은 미리보기에서 FORBIDDEN 또는 NOT_FOUND", ...)
// unit input
it.each([-1, MAX_WON + 1, 1.5, "1,000", ""])("expected.payable %p 는 INVALID_INPUT", ...)
it("expected 금액 0 과 MAX_WON 은 통과", ...)
it.each([0, -1, 2_147_483_648, 1.5])("expected.round %p 는 INVALID_INPUT", ...)
it("expenseIds 가 0개거나 201개면 INVALID_INPUT", ...)
```
- [ ] **Step 2**: `pnpm test test/unit/flow/input.test.ts && pnpm test:db test/db/pay.test.ts` → FAIL.
- [ ] **Step 3**: 구현. 세금 셈은 `taxFor`(→ `computeTax`) 하나, 미리보기도 같은 함수.
- [ ] **Step 4**: PASS + `pnpm check`.
- [ ] **Step 5: 커밋** — `feat: confirm expected amounts at pay and add pay preview`

### Task 9: 「승인 기록」 정의 한 곳 (FOLLOWUPS) — 권한 · Codex

`machine.ts`의 `approvedInRound`와 `blocked.ts`의 「최근 본인 처리」가 취소된 승인까지 센다. 정의를 이름 붙여 한 곳에 둔다.

**Files:**
- Modify: `src/flow/machine.ts`, `src/flow/blocked.ts`, `docs/FOLLOWUPS.md`(해당 줄 지움)
- Test: `test/unit/flow/machine.test.ts`, `test/db/blocked.test.ts`

**Interfaces:**
- Produces:
  - 「최근 본인 처리」: 승인은 `approval_step_completed(step)`가 참인 단계의 actor = 작성자(취소된 승인 제외), 지급은 취소 안 된 payments의 `paid_by` = 작성자 — 지금 SQL 함수 `approval_step_completed` 하나만 쓴다.
  - 회수 막기(`withdraw`): [사용자 확인] 3 답에 따라 — ⓐ D-008 그대로(취소됐어도 승인 기록이 있으면 회수 불가): `approvalState`의 이름을 `anyApprovalRecord`로 바꾸고 D-008을 주석에 적음 ⓑ 끝난 승인만: `completedApproval`로 바꾸고 D-008을 새 결정으로 대신. 답이 없으면 ⓐ(더 막는 쪽, 정한 결정 유지).
- [ ] **Step 1: 실패 시험**: `"승인했다가 취소한 본인 승인은 최근 본인 처리에 안 나온다"` · `"본인 지급을 취소하면 최근 본인 처리에서 빠진다"` · (ⓐ) `"승인을 취소해도 그 회차는 회수할 수 없다"`(지금 동작 고정) 또는 (ⓑ) `"승인을 모두 취소하면 회수할 수 있다"`.
- [ ] **Step 2–4**: FAIL → 구현 → `pnpm check && pnpm test && pnpm test:db` PASS.
- [ ] **Step 5: 커밋** — `fix: count only completed approvals as self handling`
- [ ] **Step 6: PR B2** — DECISIONS(보는 범위 = `visibleRounds` 하나 · 계좌 증빙은 올린 칸이 정함 · 지급 예상값 확인 · 회수 규칙 결과), PROGRESS 한 줄, draft PR, Codex 1회, 사용자 머지.

### Task 10: 합계 타입 `WonTotal` (R18)와 정본 문서 옮기기 — 돈 · Codex

**Files:**
- Modify: `src/money/types.ts`, `src/money/index.ts`, `src/flow/queries.ts`(`payQueue.summary`), `src/flow/pay-many.ts`(성공 합계), `docs/SCOPE.md`, `docs/FOLLOWUPS.md`, `docs/PROGRESS.md`
- Test: `test/unit/money.test.ts`, `test/db/pay.test.ts`

**Interfaces:**
- Produces:
  - `type WonTotal = bigint & { readonly __brand: "WonTotal" }`
  - `sumWonTotal(values: readonly number[]): WonTotal` — 각 값을 `won()`으로 검사(건별 상한·정수·음수 그대로 거부), 합은 상한 없음.
  - `wonTotalText(t: WonTotal): string` — 십진 글자(콤마 없음, 화면 경계에서 넘김).
  - `sumWon` 삭제(쓰는 곳이 `payQueue`뿐 — 근원은 「합계에 건별 상한」).
  - `payQueue().summary`: 5칸 모두 `string`(`wonTotalText(sumWonTotal(...))`). `payMany()` 반환 `{ results, succeededTotal: string }`.
- [ ] **Step 1: 실패 시험**
```ts
it("빈 합계는 '0'", () => expect(wonTotalText(sumWonTotal([]))).toBe("0"));
it("상한 두 건의 합도 정확하다", () => expect(wonTotalText(sumWonTotal([MAX_WON, MAX_WON]))).toBe("2000000000000000"));
it("200건 상한 합", () => expect(wonTotalText(sumWonTotal(Array(200).fill(MAX_WON)))).toBe("200000000000000000"));
it.each([[-1, "WON_NEGATIVE"], [1.5, "WON_NOT_INTEGER"], [MAX_WON + 1, "WON_TOO_LARGE"]])("건별 값 %p 는 %s", ...);
// db
it("지급 목록 합계가 Won 상한을 넘어도 목록이 나온다", ...)  // 상한 금액 두 건 → summary.payable === "2000000000000000"
it("여러 건 지급의 성공 합계는 성공 건 payable 의 합", ...)
```
- [ ] **Step 2**: `pnpm test test/unit/money.test.ts && pnpm test:db test/db/pay.test.ts` → FAIL.
- [ ] **Step 3**: 구현(`src/money`는 DB·시계 import 없음).
- [ ] **Step 4**: PASS + `pnpm check`.
- [ ] **Step 5: 커밋** — `feat: sum amounts without the per-expense cap`
- [ ] **Step 6: 문서** — `docs/SCOPE.md` §3·§4·§5를 지출·설정 설계(사용자 확인 12/25 19:38 KST)에 맞춤: `finance_officer_id`·`allow_self_approval` 문장 삭제, 성공 기준 6 「지급 줄에 계좌가 남는다」 → 「지급은 그 회차 제출본의 계좌를 가리킨다」(D-027), 시험 목록에 send_back·reassign·예상값 확인·번호 추가. FOLLOWUPS의 끝난 줄 지움. 커밋 `docs: align scope with the confirmed expense flow design`.
- [ ] **Step 7: PR B3** — PROGRESS 한 줄, draft PR, Codex 1회(돈), CI 초록 + 검토 기록 줄이면 세션 머지 가능.

---

## R·미룬 항목 → 과제

| 항목 | 과제 |
|---|---|
| R8 보는 범위 상태·회차 | 5 |
| R11 업로드 상한 한 벌 | 6 |
| R13 `doc_no` | 2 |
| R16 증빙 쓰는 순서 | 6 |
| R18 `WonTotal` | 10 |
| R20 reassign·`sent_back`·from/to | 3·4 |
| R21 지급 예상값 | 8 |
| `set_vat_deductibility` | 7 |
| 뺀 증빙 다시 넣기 · `is_account_doc` 규칙 | 6 |
| 승인 뒤 `current_seq` = 지급 단계 | 1 |
| 지급 취소 뒤 `cancel_approval` 막기 · `expense.manage` 반려 · payments 취소 칸만 | 3 |
| FOLLOWUPS 취소된 승인 셈 | 9 |

## 설계와 어긋나거나 사용자 결정이 필요한 곳

1. [사용자 확인] **번호가 한 해 9,999건을 넘으면**: 설계는 `EX-YY-NNNN`(4자리)만 적었다. 이 계획의 기본값은 자리를 늘린다(`EX-26-10000`). 자리 고정을 원하면 1만 번째 제출을 막아야 한다.
2. [사용자 확인] **작성자 본인이 `expense.manage`를 가진 경우의 반려·돌려보내기·reassign**: 설계는 「`expense.manage` 보유자」라고만 적었다. 자기 건에 이것을 허용하면 승인 뒤 회수 금지(메모리 withdraw-after-approval-blocked, D-008)를 우회하고, 자기 건 담당자를 고를 수 있다. 이 계획의 기본값은 cancel_payment처럼 「작성자 아닌 `expense.manage`」.
3. [사용자 확인] **회수 규칙과 FOLLOWUPS가 부딪힘**: D-008·지출 §4-1은 「취소됐어도 이번 회차에 승인 기록이 있으면 회수 불가」, FOLLOWUPS는 `approvedInRound`를 「끝난 단계」 정의로 맞추자고 한다(그러면 승인을 모두 취소한 뒤 회수 가능). 과제 9의 기본값은 D-008 유지, 「최근 본인 처리」만 끝난 승인으로 고친다.
4. **트리거가 쓸 수 있게 자격 정의를 SQL 함수로 옮김**(과제 4): 지출 §4-5 [제안] 「DB 트리거도 같은 조각」을 따르려면 필요하다. 계획 A 코드의 몸통을 바꾸지만 동작은 같고, 계획 A 시험 전체로 확인한다. 더 작은 대안은 트리거가 「from = 지금 담당자, 쓰는 사람이 manage」만 보고 받는 사람 자격은 앱만 보는 것이다. 이때는 정의가 한 곳이지만 DB의 보장은 약해진다.
5. **코드가 설계와 다른 곳(이 계획이 고침, 결정 필요 없음)**: ⓐ `expenses_seq_only_submitted` CHECK는 approved의 지급 단계 차례를 막는다(과제 1). ⓑ `check_decision_actor`는 관리자의 반려를 DB에서 막는다(과제 3). ⓒ `approval_steps_append_only`는 reassign 트리거가 하는 UPDATE도 막는다(과제 4: 트리거 안에서 `actor_id`만 바꿀 때 허용).
6. **문서끼리 다른 곳**: `docs/SCOPE.md` 성공 기준 6(「지급 줄에 계좌가 남는다」)·§3(`finance_officer_id`·`allow_self_approval`)은 D-024·D-027·확인된 설계와 다르다 → 과제 10에서 설계 쪽으로 맞춘다. 지출 설계 머리말의 「상태: 초안, 사용자 확인 전」도 낡았다(계획 A는 12/25 19:38 확인을 적음). 이 머리말은 설계 문서라 이 계획에서 고치지 않는다.
