# 뒤로 미룬 것

- Playwright는 아직 설치하지 않았다(화면이 없음). 화면 PR에서 `pnpm e2e`와 함께 추가한다.
- stylelint(+`stylelint-declaration-strict-value`)는 사용자가 승인함(2026-12-25 03:17 KST). 디자인 토큰을 복사해 올 때 켠다.
- TypeScript는 6.0에 고정했다. typescript-eslint가 7.x를 지원하면 올린다.
- import 금지 lint는 정적 import만 본다(`await import()`는 못 막음).
- 지급 대상 목록(승인됨 + 내가 지급자) 조회는 화면 PR에서 추가한다.
- 작성 중 세금 미리보기(FOUNDATION 1-1)용 서버 함수는 화면 PR에서 추가한다.
- 박힌 결재자·지급자가 퇴사·교체돼 멈춘 건을 넘기는 길이 없다(작성자 회수는 첫 승인 전까지만).
- 승인을 모두 취소해도 그 회차는 회수할 수 없다(D-008). 반려 뒤 고쳐 낸다.
- 설정을 고치는 길이 없어 `finance_officer_id`는 시드·DB로만 바꾼다. 역할이 `finance`가 아닌 사람도 지정된다(전부 보기는 따로).
- `DEV_LOGIN`은 운영 빌드에서도 켜면 동작한다. 실제 인증을 붙일 때 `session.ts`를 바꾸고 막는다.
- 결재 기록의 「덧붙이기만」은 코드 약속이다. DB 권한·트리거로는 막지 않았다.
