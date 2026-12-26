# 직접 써 보기: 로그인 + 배포 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 휴대폰·PC에서 아이디·비밀번호로 들어가 지출결의→결재→지급을 쓸 수 있게, 실제 로그인과 개인 GCP 배포를 붙인다.

**Architecture:** 로그인 판정은 `src/flow/session.ts` 한 곳(세션 쿠키 → `sessions` 표 → `loadActor`). 비밀번호는 Node 내장 scrypt. 배포는 같은 이미지로 Cloud Run 서비스 + 마이그레이션 작업, 증빙은 버킷 볼륨.

**Tech Stack:** Next.js 16 App Router · TypeScript strict · Drizzle 0.45 · postgres.js · Vitest · Playwright · GitHub Actions · Cloud Run · Cloud SQL Postgres 16

**Spec:** `docs/superpowers/specs/2026-12-26-trial-login-deploy-design.md`

## Global Constraints
- 새 의존성 없음(scrypt·crypto·drizzle migrator 모두 이미 있음). `any` 금지. pnpm만.
- 3층 구조 유지: 계산·판정은 `src/flow/`, 화면은 `app/`. 새 층 없음.
- 마이그레이션은 `pnpm db:generate` 로 `0002_*` 하나 덧붙임(0000 다시 만들지 않음).
- 안내 문구는 해요체, 로그인 실패 문구는 늘 「아이디나 비밀번호가 맞지 않아요」 하나, 잠김도 같은 문구.
- 상수: scrypt N=32768 r=8 p=1 솔트 16바이트 키 32바이트, 세션 14일, 실패 5번 → 15분 잠금, 비밀번호 8~128자, 아이디 `^[a-z0-9._-]{3,32}$`.
- 화면: `docs/design/tokens.css`·`SYSTEM.md` 만, 새 색·서체·radius 없음, 주 버튼 하나.
- GCP 자원 이름은 `erp-lite` 로 시작. 옛 `plant8-*` 자원은 손대지 않음. 비밀 값·회사 정보는 커밋·로그에 없음(저장소 공개).
- 커밋 제목 영어 접두어, 본문 한국어. PR A(로그인)·PR B(배포) 따로, 둘 다 draft, 사용자 머지.

## Review Focus
- 로그인 안 된 채 서버 액션을 직접 부름 → 모든 액션이 UNAUTHENTICATED(Task 3 시험).
- 쿠키 값이 엉터리·아주 김·지난 토큰 → 로그인 화면으로, 오류 화면 아님(Task 3·5 시험).
- 비밀번호 앞뒤 공백·한글·이모지 → 있는 그대로 해시(자르지 않음), 128자 넘으면 거절(Task 1 시험).
- 아이디 대문자 입력 → 소문자로 바꿔 저장·비교(Task 4 시험).
- 관리자가 자기 자신을 비활성·아이디 지우기 → 마지막 열쇠 관리자 보호가 막음(Task 3 시험).

---

### Task 1: 비밀번호 해시
**Files:** Create `src/flow/password.ts` · Test `test/unit/flow/password.test.ts`
**Interfaces — Produces:** `hashPassword(plain: string): Promise<string>`, `verifyPassword(plain: string, stored: string): Promise<boolean>`, `passwordInput` (zod, 8~128자), `DUMMY_HASH: string`(없는 아이디용).
- [ ] 실패 시험: 해시는 `scrypt$32768$8$1$` 로 시작, 같은 비밀번호 두 번 해시가 다름, 맞음 true·틀림 false, 형식 깨진 stored 는 false(던지지 않음), `passwordInput` 이 7자·129자 거절·8자·128자·「 가나다라마바사아 」(공백 포함) 통과.
- [ ] `pnpm vitest run test/unit/flow/password.test.ts` → FAIL
- [ ] 구현: `crypto.scrypt`(promisify, maxmem 64MiB), 비교는 `timingSafeEqual`.
- [ ] 같은 명령 → PASS, 커밋 `feat: add scrypt password hashing`

### Task 2: 표 바꾸기
**Files:** Modify `db/schema.ts` · Create `db/migrations/0002_*.sql`(생성) · Test `test/db/constraints.test.ts`
**Interfaces — Produces:** `users.loginId`(text unique null), `users.passwordHash`(text null), `users.failedLogins`(int not null 0), `users.lockedUntil`(timestamptz null), 표 `sessions { tokenHash text pk, userId → users.id not null, createdAt, expiresAt not null }` + `user_id` 색인.
- [ ] 실패 시험: 같은 login_id 두 사람 → 유일 위반, `failed_logins < 0` 거절(check), login_id 소문자 아닌 값 거절(check `login_id = lower(login_id)`).
- [ ] `pnpm db:generate` 후 `pnpm test:db test/db/constraints.test.ts` → PASS, 마이그레이션 journal 시험 통과. 커밋 `feat: add login columns and sessions table`

### Task 3: 로그인·세션 판정
**Files:** Create `src/flow/login.ts` · Modify `src/flow/session.ts`, `src/flow/access.ts`(`loginableKeyHolders`), `src/flow/admin-apply.ts`(비활성 때 세션 지움), `src/flow/errors.ts`(`LOGIN_FAILED`) · Test `test/db/login.test.ts`, 기존 `test/db/bridge.test.ts` 유지
**Interfaces — Consumes:** Task 1·2. **Produces:**
`login(db: Db, input: { loginId: string; password: string }, clock: Clock): Promise<{ token: string; expiresAt: Date }>`(실패는 `AppError("LOGIN_FAILED")`),
`logout(db: Db, token: string): Promise<void>`,
`actorFromToken(db: Db, token: string, clock: Clock): Promise<Actor>`(없음·만료·비활성 → `UNAUTHENTICATED`),
session.ts: `currentActor(db)` = 쿠키 `session` 우선, 없을 때만 지금의 개발 로그인 길; `startSession(db, input)`·`endSession(db)` 가 쿠키를 쓰고 지움(운영이면 secure).
- [ ] 실패 시험: 맞으면 토큰(base64url 43자)·sessions 에는 SHA-256 만; 틀림 5번째에 `locked_until = now+15분`, 잠긴 동안 맞는 비밀번호도 LOGIN_FAILED, 15분 뒤(시계 주입) 성공하고 `failed_logins=0`; 없는 아이디도 LOGIN_FAILED; 만료 토큰·지운 토큰·임의 문자열·10KB 문자열 → UNAUTHENTICATED; 비활성으로 돌리면 그 사람 sessions 0줄; `loginableKeyHolders` 가 login_id 없는 관리자를 세지 않음 → 그 상태에서 마지막 로그인 가능 관리자 비활성은 막힘; 로그인 안 된 actor 로 지출 액션 → UNAUTHENTICATED.
- [ ] `pnpm test:db test/db/login.test.ts test/db/bridge.test.ts` → FAIL 후 구현 → PASS
- [ ] 커밋 `feat: real login sessions with lockout`

### Task 4: 계정 만들기
**Files:** Modify `src/flow/admin-apply.ts`(`user:create`·`user:update` 에 `loginId` 선택 칸), `src/flow/admin-action.ts` 또는 같은 층의 액션 진입점(`setPassword`), `src/flow/admin-setup.ts`, `db/admin-cli.ts` · Test `test/db/admin-write.test.ts`, `test/db/install.test.ts`
**Interfaces — Produces:** `setPassword(db: Db, actor: Actor, input: { userId: number; password: string }, clock: Clock): Promise<void>`(능력 `settings.people`, `admin_events` 에 `{ kind: "password", userId }` 만, `failed_logins`·`locked_until` 초기화, 그 사람 세션 지움); `install` 입력에 `adminLogin`·`adminPassword`, `trial?: boolean`.
- [ ] 실패 시험: 「Kim.A」 → `kim.a` 로 저장, 겹치는 아이디는 이름 칸처럼 안내 오류; `setPassword` 뒤 `admin_events` 어디에도 비밀번호 문자열 없음; 능력 없는 사람은 FORBIDDEN; install 뒤 관리자가 login 성공; `trial` 이면 「시험 직원」「시험 팀장」(팀장으로 지정)「시험 경영관리」(지급 역할) 3명이 같은 비밀번호로 로그인되고, 직원 지출결의가 기본 결재 순서로 막히지 않음.
- [ ] CLI: `pnpm admin:install --company <> --team <> --admin <> --login <> [--trial]`, 표준 입력 1줄째 INSTALL_SECRET, 2줄째 비밀번호(터미널이면 둘 다 가려서).
- [ ] `pnpm test:db test/db/admin-write.test.ts test/db/install.test.ts` → PASS, 커밋 `feat: admin sets login id and password`

### Task 5: 화면
**Files:** Create `app/login/page.tsx`, `app/login/login-form.tsx`, `app/login/login.css` · Modify `app/top-bar.tsx`(로그아웃), `app/settings/people/person-form.tsx`(아이디 칸·비밀번호 정하기), 로그인 안 됨 처리(UNAUTHENTICATED → `/login` 으로 보내는 기존 공통 지점), `app/actions.ts` · Test `e2e/login.spec.ts`, `test/unit/*` 해당 view 시험
- [ ] 실패 E2E: 쿠키 없이 `/expenses` → `/login`; 틀린 비밀번호 → 문구 하나, 입력값 유지; 맞으면 첫 화면; 로그아웃 → `/login`, 뒤로 가기로 화면 안 보임; 쿠키 없이 `/api/evidence/<uuid>` → 401/리다이렉트(내용 없음); 관리자가 사람 패널에서 아이디·비밀번호 정한 뒤 그 사람으로 로그인.
- [ ] 로그인 화면: 아이디(autocomplete username, 소문자), 비밀번호(current-password), 주 버튼 「들어가기」, 오류는 버튼 위 한 줄. 375·768·1280 넘침 없음.
- [ ] `pnpm e2e e2e/login.spec.ts` → PASS, `pnpm check` 초록, 커밋 `feat: login screen and logout`

### Task 6: 문서·PR A
- [ ] DECISIONS 에 D-051(로그인 판정 한 곳·상수), D-052(로그인 가능 = 활성+아이디+비밀번호), FOLLOWUPS 에 「본인 비밀번호 바꾸기」, SCOPE 의 「실제 로그인 나중」 줄 고침, PROGRESS 한 줄.
- [ ] 화면 확인 1회(375·768·1280 실측+캡처), Codex 독립 검토 1회(최신 모델, medium; 거절·로그인 불가면 Opus). 막는 문제 5종만 고침.
- [ ] draft PR A, CI 초록 확인.

### Task 7: 이미지·마이그레이션·health
**Files:** Create `Dockerfile`, `.dockerignore`, `db/migrate.ts`, `app/api/health/route.ts` · Modify `package.json`(`db:migrate:prod`) · Test `test/db/health.test.ts`
- [ ] 실패 시험: health 처리 함수가 DB 가 있으면 `{ ok: true }` 200, DB 연결 실패면 503(비밀 값·오류 원문 안 보임).
- [ ] `db/migrate.ts`: `drizzle-orm/postgres-js/migrator` 로 `db/migrations` 적용, 끝나면 연결 닫음.
- [ ] Dockerfile: node:22-slim, corepack pnpm, `pnpm install --frozen-lockfile` → `pnpm build` → 운영 의존성만 남김, `PORT=8080`, `CMD pnpm start`; 같은 이미지로 `pnpm db:migrate:prod`·`pnpm admin:install` 가능. 로컬에 docker 가 있으면 빌드 확인, 없으면 CI 에서 확인한다고 적기.
- [ ] 커밋 `feat: container image, prod migrate and health`

### Task 8: 배포 워크플로·GCP 준비 스크립트·PR B
**Files:** Create `.github/workflows/deploy.yml`, `scripts/gcp-setup.sh`, `scripts/gcp-install-admin.sh` · Modify `README.md`(배포 절)
- [ ] deploy.yml: `workflow_run`(CI, main, success) + `workflow_dispatch`; 변수 `GCP_PROJECT_ID`·`GCP_PROJECT_NUMBER`·`GCP_REGION`; WIF 인증 → Artifact Registry `erp-lite` 에 sha 태그 → Cloud Run 작업 `erp-lite-migrate` 갱신·실행(--wait) → 서비스 `erp-lite` 배포(min 0, max 2, `--add-cloudsql-instances`, 비밀 `DATABASE_URL`·`INSTALL_SECRET`, `EVIDENCE_STORE=local`, `EVIDENCE_DIR=/mnt/evidence`, 버킷 볼륨, `--allow-unauthenticated`) → `/api/health` 200 확인.
- [ ] gcp-setup.sh: `set -euo pipefail`, 인자 `<프로젝트 id>`, 여러 번 돌려도 같음(있으면 건너뜀). Spec §5 목록 그대로. DB 비밀번호는 `openssl rand` 로 만들어 Secret Manager 에만, 화면에 안 찍음. 끝에 GitHub 변수 3개 값과 설정 링크 출력.
- [ ] gcp-install-admin.sh: 비밀번호를 `read -s` 로 받아 임시 비밀로 넣고 `erp-lite-install` 작업 실행 뒤 임시 비밀 지움.
- [ ] `bash -n scripts/*.sh`, shellcheck 있으면 통과, actionlint 있으면 통과.
- [ ] 커밋 `feat: deploy workflow and GCP setup scripts`, PROGRESS 한 줄, draft PR B.
