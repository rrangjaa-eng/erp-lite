# erp-lite 규칙

## 1. 프로젝트
- 개인 소유의 작은 ERP. 지출결의 → 결재 → 지급부터 만든다. 회사 고유 규칙은 코드가 아니라 설정값(settings 표)으로 둔다.
- 스택: Next.js(App Router, Server Actions) + TypeScript strict · Drizzle ORM · PostgreSQL · Vitest · Playwright. 패키지 매니저는 pnpm만.
- 명령: `pnpm dev` · `pnpm test`(단위) · `pnpm test:db`(통합, 로컬 DB 필요) · `pnpm e2e`(화면 PR에서 추가) · `pnpm check`(lint+typecheck+dup) · `pnpm dup`(복사 코드 검사) · `pnpm db:generate`·`pnpm db:migrate`·`pnpm db:seed`(`DATABASE_URL` 필요)
- 구조(3층): `src/money/`(순수 계산, DB·시계 import 금지) · `src/flow/`(상태 전이·권한·DB 쓰기) · `app/`(화면). 이 셋 밖에 새 층을 만들지 않는다.
- 설계 정본: `docs/SCOPE.md`. 정한 결정: `docs/DECISIONS.md`(한 줄씩).

## 2. 돈 규칙 (정본은 `src/money/`, 화면·DB는 이것만 부른다)
- 금액은 **정수 원(bigint)**, 세율은 **만분율 정수**. 부동소수로 돈을 셈하지 않는다.
- 같은 계산은 한 곳에만 둔다. 두 번째 사본이 필요해 보이면 공용 함수를 고친다.
- 계산 결과(세액·지급액)는 지출결의에 저장하고, 화면은 저장값을 보여 준다(다시 셈하지 않음). 계산 근거(식)도 함께 저장한다.

## 3. 작업 방식
- 스킬(superpowers, Skill 도구로 실제로 부른다 — 사용자 12/25 03:32 KST 「슈퍼파워로 진행해」. GSD는 쓰지 않는다):
  - 새 기능·범위 변경·설계: `superpowers:brainstorming` → 설계 문서(`docs/superpowers/specs/`)를 사용자가 확인 → `superpowers:writing-plans`. **확인 전에는 코드를 쓰지 않는다.**
  - 코드: `superpowers:test-driven-development` · 실패·오류: `superpowers:systematic-debugging` · 커밋·「됐다」 전: `superpowers:verification-before-completion` · 돈·권한 독립 검토: `superpowers:requesting-code-review`(§4).
  - 하위 에이전트 지시문에도 부를 스킬을 적는다. PR 본문에 실제로 부른 스킬과 시각(KST)을 적는다.
- TDD: 실패 시험 → 최소 구현 → 정리. 숫자 입력은 경계값 시험(0·음수·아주 큰 수·소수)을 꼭 쓴다.
- 요청받지 않은 기능·추상화·리팩터를 넣지 않는다. 200줄을 50줄로 줄일 수 있으면 줄인다.
- 근원부터 고친다: 증상만 가리는 예외 분기·복사 금지. 같은 원인을 쓰는 곳을 함께 고친다.
- 상태는 **해당 표의 상태 칸**에 저장한다. 로그를 읽어 상태를 알아내지 않는다.
- 커밋 제목은 영어 접두어(feat/fix/docs/chore) + 요약, 본문은 한국어. 한 커밋 한 의도.
- 시크릿은 코드·커밋에 넣지 않는다. `any` 금지. 새 의존성은 이유 한 줄과 사용자 승인 뒤.

## 4. 검토 (PR마다 한 번, 이 표가 정본)

| 바뀐 것 | 하는 것 |
|---|---|
| 문서만 | 없음 |
| 코드 | CI 초록(lint·typecheck·단위·통합·E2E) |
| 화면 | 위 + **화면 확인 1회**: `CI=true` 빌드에서 375·768·1280 폭 DOM 실측(넘침·잘림·주 버튼 1개)과 캡처를 한 에이전트가 한 번에. 판정은 실측으로만 |
| 돈·권한 (`src/money/`, `src/flow/`의 권한·지급, `db/migrations/`, 인증) | 위 + **독립 검토 1회**: Codex(최신 모델, 추론 medium). 로그인이 안 되면 Opus가 대신하고 멈추지 않는다 |

- **막는 문제는 다섯 가지뿐**: 돈이 틀림 · 권한이 샘 · 데이터를 잃음 · 주 흐름에서 화면이 죽음 · CI 빨강. 이것만 고치고 고친 부분만 다시 확인한다. 나머지 지적은 `docs/FOLLOWUPS.md`에 한 줄로 적고 넘어간다.
- 계획 검토·세션 나누기·보조 스레드는 없다. 계획은 `docs/SCOPE.md`의 성공 기준과 시험 목록으로 대신한다.
- 모델: 구현·시험은 Sonnet, 판단과 Opus 대체 검토는 Opus. 하위 에이전트는 꼭 필요할 때만, model을 적어서.

## 5. PR·머지
- PR은 draft로 연다. ready 전환은 사용자 확인 뒤. force push·main 직접 푸시 금지. 푸시 전 `pnpm check`와 관련 시험.
- **사용자가 머지**: `db/migrations/`, 인증·권한, `.github/workflows/`, 이 파일. 이런 변경은 별도 PR로 뗀다.
- 그 밖의 PR은 CI 초록 + 위 표의 검토 기록(PR 본문 한 줄)이 있으면 세션이 머지해도 된다.

## 6. 화면
- 기준: `docs/design/tokens.css`와 `docs/design/SYSTEM.md`(둘 다 이 저장소 것, 옛 저장소 것 아님). 새 색·서체·radius를 만들지 않는다. 바꿀 땐 tokens.css 먼저 + DECISIONS.md 한 줄.
- 색: 노랑은 지금 메뉴·주 버튼 하나·고른 줄에만, 바탕은 연한 살구, 도장·반려는 빨강. 하늘색은 쓰지 않는다. 글꼴은 제목·본문 모두 Pretendard 하나(숫자 고정폭).
- 모든 요소는 포근하고 사랑스럽게, 단 화면 전체가 어우러지는지로 판단한다: 한 화면에 눈에 띄는 것 1~2개, 장식으로 표 줄 수를 줄이지 않음, 금액·세금·오류·반려는 정확함 먼저, 말투는 해요체.
- 안내 문구 최소, 기본값은 시스템이 채움, 주 버튼 하나, 확인 창 대신 되돌리기, 숫자를 누르면 계산 근거가 보인다.
- 디자인이 확정돼 알려지기 전에는 화면·색·글꼴·공용 UI 부품을 만들지 않는다.

## 7. 비용 기록
- PR마다 `docs/PROGRESS.md`에 한 줄: 날짜(KST) · PR · 실서비스 줄 수 · 시험 줄 수 · 하위 에이전트 토큰 합(잴 수 있는 만큼, 못 잰 것은 「못 잼」).
