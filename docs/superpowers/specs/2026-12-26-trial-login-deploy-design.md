# 직접 써 보기: 실제 로그인 + 개인 GCP 배포 설계

작성 2026-12-26 KST · 근거 main 53d0f19 · 계획안 사본 `/mnt/project-files/erp-lite-trial/PLAN.md`
표시: [정함] 사용자가 정함 · [내 판단] 이 문서가 정한 것(쉽게 바꿀 수 있음) · [확인 필요] 만들 때 실제로 확인

## 1. 왜
첫 버전(지출결의→결재→지급)은 로컬에서만 돈다. 사용자가 휴대폰·PC에서 직접 써 본 뒤 다음 기능을 정한다(사용자 카드 12/26 20:26 KST).
공개 데모는 하지 않는다(12/5 결정). 아무나 들어와 쓸 수 없어야 한다.

## 2. 목표 / 하지 않는 것 / 실패
- 목표: 인터넷 주소 하나, 아이디·비밀번호 로그인, 직원·팀장·경영관리·관리자 계정 4개로 흐름 끝까지.
- 하지 않는 것: 가입 화면, 비밀번호 찾기 메일, 구글 로그인, 본인 비밀번호 바꾸기 화면(→ FOLLOWUPS), 스테이징 따로 두기.
- 실패로 보는 것: 로그인 없이 화면·증빙이 열림, 비활성 사람이 계속 씀, 비밀번호가 로그·DB에 그대로 남음, 옛 프로그램(GCP 같은 프로젝트)의 자원이 바뀜.

## 3. 방법
| | 고름 |
|---|---|
| A. 개인 GCP에 새 Cloud SQL(가장 작은 사양) + Cloud Run + 증빙 버킷 | **[정함] 사용자 카드 12/26 KST** |
| B. Cloud Run + 무료 외부 DB(Neon) | 안 고름(첫 접속 느림, 가입 하나 더) |
| 옛 Cloud SQL 서버 안에 DB 하나 더 | 뺌(옛 배포 건드림) |

모든 자원 이름은 `erp-lite-` 로 시작하고, 개인 GCP 프로젝트 안에서 옛 프로그램의 자원은 읽지도 바꾸지도 않는다.

## 4. 로그인
### 4-1 표 (마이그레이션 하나 덧붙임, 배포 전이 아니므로 0000 을 다시 만들지 않는다 — D-022 끝)
- `users` 에 칸 추가: `login_id text unique`(비면 로그인 못 함), `password_hash text`, `failed_logins int not null default 0`, `locked_until timestamptz`.
- 새 표 `sessions`: `token_hash text primary key`(쿠키 값의 SHA-256), `user_id`, `created_at`, `expires_at`.
- [내 판단] 비밀번호 해시 = Node 내장 `scrypt`(N=2^15, r=8, p=1, 솔트 16바이트), 문자열 `scrypt$N$r$p$솔트$해시`. 새 의존성 없음.

### 4-2 규칙
- 로그인 판정은 `src/flow/session.ts` 한 곳. `currentActor` 는 세션 쿠키 → `sessions` 에서 만료 전 줄 → `loadActor`(활성 확인 그대로). 개발용 로그인은 지금처럼 `DEV_LOGIN=1` 이고 운영 빌드가 아닐 때만 남는다(E2E·로컬, D-013·D-038 유지).
- 쿠키 `session`: 32바이트 난수, httpOnly, sameSite=lax, path=/, 운영에서는 secure. 유효 14일 [내 판단], 로그아웃하면 그 줄을 지운다.
- 틀린 비밀번호 5번 → 15분 잠금 [내 판단]. 숫자는 `users` 칸이 정본(로그를 읽지 않는다). 없는 아이디도 같은 시간 걸리게 가짜 해시를 한 번 계산하고, 안내 문구는 늘 「아이디나 비밀번호가 맞지 않아요」 하나.
- 사람을 비활성으로 돌리면 그 사람의 세션을 같은 트랜잭션에서 지운다.
- 「로그인할 수 있는 사람」 = 활성 + `login_id`·`password_hash` 있음. `loginableKeyHolders`(access.ts, 마지막 열쇠 관리자 보호)가 이 정의를 쓰게 고친다 — 지금 주석의 「실제 로그인 전엔 활성과 같다」를 끝낸다.
- 서버 액션의 출처 검사는 Next 기본을 그대로 쓴다.

### 4-3 계정 만들기
- 관리자(`settings.people`)가 설정 › 사람에서 아이디와 비밀번호를 정한다. 아이디는 지금 사람 바꾸기(미리보기·기록)에 칸 하나로 들어가고, 비밀번호는 따로 「비밀번호 정하기」로 저장한다. 기록(`admin_events`)에는 「비밀번호를 정함」만 남기고 값은 남기지 않는다.
- 첫 관리자: `pnpm admin:install` 에 `--login` 을 더하고, 비밀번호는 표준 입력(INSTALL_SECRET 다음 줄)으로 받는다. [내 판단] 시험용 사람 3명(직원·팀장·경영관리)과 팀장 지정은 `--trial` 일 때만 만들고 같은 첫 비밀번호를 쓴다. 이름은 「시험 직원」처럼 꾸민 이름.

### 4-4 화면
- `/login` 한 화면: 아이디, 비밀번호, 주 버튼 「들어가기」. 확정 디자인(`docs/design/tokens.css`, `SYSTEM.md`) 그대로, 새 색·서체 없음. 로그인 안 된 요청은 `/login` 으로 보낸다.
- 맨 위 줄에 로그아웃. 사람 편집 패널에 아이디 칸과 「비밀번호 정하기」.
- 검토: 화면 확인 1회(375·768·1280, CLAUDE.md §4) + Codex 독립 검토 1회(인증).

## 5. 배포
- 이미지: Dockerfile(Node 22, `pnpm build` 결과 + 운영 의존성). [내 판단] 마이그레이션은 `drizzle-orm` 의 migrator 를 쓰는 `db/migrate.ts`(새 의존성 없음)를 Cloud Run 작업으로 같은 이미지에서 돌린다.
- 서비스 `erp-lite`(asia-northeast3): 최소 인스턴스 0, 최대 2, Cloud SQL 연결, 비밀 값은 Secret Manager(`DATABASE_URL`, `INSTALL_SECRET` 은 첫 관리자 작업에만 — 웹 앱은 읽지 않음). 주소는 누구나 열 수 있지만 화면은 로그인 뒤에만.
- 증빙: 버킷 `erp-lite-evidence-<프로젝트>` 를 Cloud Run 볼륨으로 `/mnt/evidence` 에 붙이고 `EVIDENCE_STORE=local`, `EVIDENCE_DIR=/mnt/evidence`. 지금 코드 그대로. [확인 필요] 새 파일 만들기(`wx`)가 버킷 볼륨에서 되는지 — 안 되면 버킷 저장 구현을 `evidence-store.ts` 에 하나 더한다.
- `/api/health`: 200, DB 한 줄 조회.
- 워크플로 `.github/workflows/deploy.yml`: main 에서 CI 가 초록일 때와 손으로 돌릴 때. Workload Identity(키 파일 없음) → 이미지 올림 → 마이그레이션 작업 → 서비스 배포 → health 확인.
- 처음 준비 `scripts/gcp-setup.sh`(Cloud Shell 에서 사용자가 한 번, 여러 번 돌려도 같음): API 켜기, 이미지 저장소, 서비스 계정 2개(실행·배포), 이 저장소 전용 Workload Identity, Cloud SQL `erp-lite-db`(db-f1-micro, Postgres 16, 자동 백업), DB·사용자(비밀번호는 만들어 Secret Manager 로만), 버킷, `INSTALL_SECRET`. 끝에 GitHub 에 넣을 변수 3개(프로젝트 id·번호·지역)만 보여 준다.
- 첫 관리자 만들기: 같은 이미지로 `admin:install` 작업을 한 번 돌리는 명령을 준다(비밀번호는 Cloud Shell 에서 화면에 안 보이게 입력, 끝나면 남지 않게).

## 6. PR 나누기 (CLAUDE.md §5: 둘 다 사용자 머지)
1. **PR A 로그인**: 마이그레이션, session.ts, 계정 만들기, `/login`, 로그아웃, 시험. 
2. **PR B 배포**: Dockerfile, migrate.ts, health, deploy.yml, gcp-setup.sh, 문서(README 배포 절).

## 7. 시험 (먼저 쓰고 구현)
- 비밀번호 해시·검사(맞음·틀림·형식 깨짐·아주 긴 입력), 세션 만료·로그아웃·비활성 즉시 끊김, 5번 잠금·15분 뒤 풀림(시계 주입), 없는 아이디 같은 답, 운영 빌드에서 개발 로그인 계속 거절(bridge.test 유지), 마지막 열쇠 관리자 보호가 로그인 못 하는 사람을 세지 않음, `admin_events` 에 비밀번호 없음, 로그인 없이 `/expenses`·`/api/evidence` 가 열리지 않음(E2E).
- 배포는 실제 배포 뒤 휴대폰 폭으로 로그인→지출결의→결재→지급 한 바퀴(스레드가 브라우저로 직접).

## 8. 비용 [추정]
토큰 120만~230만(누적 약 660만~770만, 650만 선 넘는 것은 사용자가 카드에서 알고 고름). 매달 약 1.5만~2.5만원(Cloud SQL 가장 작은 사양 + 저장 소량, Cloud Run 은 무료 범위 안으로 짐작).
