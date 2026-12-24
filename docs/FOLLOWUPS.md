# 뒤로 미룬 것

- Playwright는 아직 설치하지 않았다(화면이 없음). 화면 PR에서 `pnpm e2e`와 함께 추가한다.
- [승인 필요] stylelint(+`declaration-strict-value`): 토큰 값 검사용 새 개발 의존성.
- [승인 필요] jscpd: 복사 코드 감지용 새 개발 의존성.
- TypeScript는 6.0에 고정했다. typescript-eslint가 7.x를 지원하면 올린다.
- import 금지 lint는 정적 import만 본다(`await import()`는 못 막음).
