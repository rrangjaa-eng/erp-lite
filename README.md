erp-lite — 지출결의 → 결재 → 지급을 다루는 작은 ERP.  
설치: `pnpm i`  
확인: `pnpm check && pnpm test`
  
통합 시험: 로컬 Postgres 16, `DATABASE_URL`(기본 `postgres://postgres:postgres@localhost:5432/erp_test`) 뒤 `pnpm test:db`. 시험이 표를 비우므로 시험 전용 DB를 쓴다.
