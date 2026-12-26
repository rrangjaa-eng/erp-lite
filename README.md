erp-lite — 지출결의 → 결재 → 지급을 다루는 작은 ERP.  
설치: `pnpm i`  
확인: `pnpm check && pnpm test`
  
통합 시험: 로컬 Postgres 16, `DATABASE_URL`(기본 `postgres://postgres:postgres@localhost:5432/erp_test`) 뒤 `pnpm test:db`. 시험이 표를 비우므로 시험 전용 DB를 쓴다.

## 배포 (개인 GCP, Cloud Run + Cloud SQL, 서울)
1. 처음 준비(Cloud Shell): `git clone https://github.com/rrangjaa-eng/erp-lite && cd erp-lite && bash scripts/gcp-setup.sh <프로젝트 id>`
2. GitHub [Actions 변수](https://github.com/rrangjaa-eng/erp-lite/settings/variables/actions)에 3개를 넣어요(값은 1 끝에 나와요): `GCP_PROJECT_ID` · `GCP_PROJECT_NUMBER` · `GCP_REGION`
3. Actions 의 Deploy 를 main 에서 한 번 돌려요. 그 뒤로는 main 의 CI 가 초록이면 저절로 배포돼요.
4. 첫 관리자(Cloud Shell): `cd erp-lite && bash scripts/gcp-install-admin.sh <프로젝트 id>`

**매달 비용 멈추기**: `gcloud sql instances delete erp-lite-db --project <프로젝트 id>` (데이터와 자동 백업이 함께 지워져요. 다시 쓰려면 1부터 하고 Deploy 와 첫 관리자를 다시 해요.)
