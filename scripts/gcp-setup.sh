#!/usr/bin/env bash
# 처음 준비: Cloud Shell 에서 한 번. 여러 번 돌려도 같다(있는 것은 건너뛴다).
#   bash scripts/gcp-setup.sh <프로젝트 id>
# 만드는 것의 이름은 모두 erp-lite 로 시작한다. 비밀 값은 Secret Manager 에만 넣고 화면에 찍지 않는다.
set -euo pipefail
# gcloud 가 명령(DB 비밀번호 포함)을 파일 로그에 남기지 않게 끈다.
export CLOUDSDK_CORE_DISABLE_FILE_LOGGING=1 CLOUDSDK_CORE_DISABLE_PROMPTS=1

PROJECT="${1:-}"
if [[ ! "$PROJECT" =~ ^[a-z][a-z0-9-]{4,28}[a-z0-9]$ ]]; then
  echo "쓰는 법: bash scripts/gcp-setup.sh <프로젝트 id>" >&2
  exit 1
fi
REGION=asia-northeast3
REPO=rrangjaa-eng/erp-lite
SERVICE=erp-lite
AR_REPO=erp-lite
INSTANCE=erp-lite-db
DB=erp
DB_USER=erp
DB_SECRET=erp-lite-database-url
INSTALL_SECRET_NAME=erp-lite-install-secret
BUCKET="erp-lite-evidence-$PROJECT"
RUN_SA="erp-lite-run@$PROJECT.iam.gserviceaccount.com"
DEPLOY_SA="erp-lite-deploy@$PROJECT.iam.gserviceaccount.com"
POOL=erp-lite-github
PROVIDER=github
CONNECTION="$PROJECT:$REGION:$INSTANCE"

g() { gcloud --project "$PROJECT" "$@"; }
exists() { "$@" >/dev/null 2>&1; }
# 방금 만든 서비스 계정은 잠시 안 보일 수 있다.
retry() {
  for _ in 1 2 3 4 5 6; do
    "$@" >/dev/null && return 0
    sleep 10
  done
  "$@" >/dev/null
}

PROJECT_NUMBER="$(g projects describe "$PROJECT" --format='value(projectNumber)')"

echo "1/7 API 켜기"
g services enable run.googleapis.com sqladmin.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com iam.googleapis.com iamcredentials.googleapis.com \
  sts.googleapis.com cloudresourcemanager.googleapis.com storage.googleapis.com

echo "2/7 이미지 저장소와 서비스 계정"
exists g artifacts repositories describe "$AR_REPO" --location "$REGION" ||
  g artifacts repositories create "$AR_REPO" --location "$REGION" --repository-format docker
for name in erp-lite-run erp-lite-deploy; do
  exists g iam service-accounts describe "$name@$PROJECT.iam.gserviceaccount.com" ||
    g iam service-accounts create "$name"
done

echo "3/7 Cloud SQL (처음에는 10분쯤 걸려요)"
# db-f1-micro 는 Enterprise 판에만 있다(Postgres 16 의 기본은 Enterprise Plus).
exists g sql instances describe "$INSTANCE" ||
  g sql instances create "$INSTANCE" --region "$REGION" --database-version POSTGRES_16 \
    --edition enterprise --tier db-f1-micro --storage-size 10GB --backup-start-time 18:00
exists g sql databases describe "$DB" --instance "$INSTANCE" ||
  g sql databases create "$DB" --instance "$INSTANCE"

echo "4/7 비밀 값"
for secret in "$DB_SECRET" "$INSTALL_SECRET_NAME"; do
  exists g secrets describe "$secret" || g secrets create "$secret" --replication-policy automatic
done
has_version() {
  local found
  found="$(g secrets versions list "$1" --filter='state=enabled' --format='value(name)')"
  [[ -n "$found" ]]
}
db_user="$(g sql users list --instance "$INSTANCE" --filter="name=$DB_USER" --format='value(name)')"
# 사용자나 주소 중 하나라도 없으면 비밀번호를 새로 만들어 둘을 같이 맞춘다.
if [[ -z "$db_user" ]] || ! has_version "$DB_SECRET"; then
  password="$(openssl rand -hex 24)"
  if [[ -z "$db_user" ]]; then
    g sql users create "$DB_USER" --instance "$INSTANCE" --password "$password"
  else
    g sql users set-password "$DB_USER" --instance "$INSTANCE" --password "$password"
  fi
  # 주소 꼴은 test/unit/db-url.test.ts 가 지킨다.
  printf 'postgres://%s:%s@/%s?host=/cloudsql/%s' "$DB_USER" "$password" "$DB" "$CONNECTION" |
    g secrets versions add "$DB_SECRET" --data-file=-
  unset password
fi
has_version "$INSTALL_SECRET_NAME" ||
  openssl rand -hex 32 | tr -d '\n' | g secrets versions add "$INSTALL_SECRET_NAME" --data-file=-

echo "5/7 증빙 버킷과 권한"
exists g storage buckets describe "gs://$BUCKET" ||
  g storage buckets create "gs://$BUCKET" --location "$REGION" \
    --uniform-bucket-level-access --public-access-prevention
retry g storage buckets add-iam-policy-binding "gs://$BUCKET" \
  --member "serviceAccount:$RUN_SA" --role roles/storage.objectUser
retry g projects add-iam-policy-binding "$PROJECT" \
  --member "serviceAccount:$RUN_SA" --role roles/cloudsql.client --condition None
for secret in "$DB_SECRET" "$INSTALL_SECRET_NAME"; do
  retry g secrets add-iam-policy-binding "$secret" \
    --member "serviceAccount:$RUN_SA" --role roles/secretmanager.secretAccessor
done

echo "6/7 서비스와 마이그레이션 작업의 자리"
# 배포 계정의 권한을 이 둘에만 주려고 먼저 만든다. 내용은 첫 배포가 바꾼다.
# 누구나 열 수 있게 하는 설정도 여기서 한 번만 한다(화면은 로그인 뒤에만).
# 이미 있으면 건드리지 않는다(돌고 있는 것을 빈 이미지로 덮으면 안 된다).
found="$(g run services list --region "$REGION" --filter="metadata.name=$SERVICE" --format='value(metadata.name)')"
[[ -n "$found" ]] ||
  retry g run deploy "$SERVICE" --region "$REGION" --service-account "$RUN_SA" \
    --image us-docker.pkg.dev/cloudrun/container/hello --allow-unauthenticated
found="$(g run jobs list --region "$REGION" --filter='metadata.name=erp-lite-migrate' --format='value(metadata.name)')"
[[ -n "$found" ]] ||
  retry g run jobs create erp-lite-migrate --region "$REGION" --service-account "$RUN_SA" \
    --image us-docker.pkg.dev/cloudrun/container/job

echo "7/7 GitHub 배포 계정(키 파일 없음)"
retry g run services add-iam-policy-binding "$SERVICE" --region "$REGION" \
  --member "serviceAccount:$DEPLOY_SA" --role roles/run.developer
retry g run jobs add-iam-policy-binding erp-lite-migrate --region "$REGION" \
  --member "serviceAccount:$DEPLOY_SA" --role roles/run.developer
# 배포가 끝났는지 확인하는 읽기 권한.
retry g projects add-iam-policy-binding "$PROJECT" \
  --member "serviceAccount:$DEPLOY_SA" --role roles/run.viewer --condition None
retry g artifacts repositories add-iam-policy-binding "$AR_REPO" --location "$REGION" \
  --member "serviceAccount:$DEPLOY_SA" --role roles/artifactregistry.writer
retry g iam service-accounts add-iam-policy-binding "$RUN_SA" \
  --member "serviceAccount:$DEPLOY_SA" --role roles/iam.serviceAccountUser
exists g iam workload-identity-pools describe "$POOL" --location global ||
  g iam workload-identity-pools create "$POOL" --location global
exists g iam workload-identity-pools providers describe "$PROVIDER" \
  --workload-identity-pool "$POOL" --location global ||
  retry g iam workload-identity-pools providers create-oidc "$PROVIDER" \
    --workload-identity-pool "$POOL" --location global \
    --issuer-uri https://token.actions.githubusercontent.com \
    --attribute-mapping 'google.subject=assertion.sub,attribute.repository=assertion.repository' \
    --attribute-condition "assertion.repository=='$REPO' && assertion.ref=='refs/heads/main'"
retry g iam service-accounts add-iam-policy-binding "$DEPLOY_SA" \
  --role roles/iam.workloadIdentityUser \
  --member "principalSet://iam.googleapis.com/projects/$PROJECT_NUMBER/locations/global/workloadIdentityPools/$POOL/attribute.repository/$REPO"

cat <<DONE

준비가 끝났어요. GitHub 에 변수 3개를 넣어 주세요.
  https://github.com/$REPO/settings/variables/actions
  GCP_PROJECT_ID      $PROJECT
  GCP_PROJECT_NUMBER  $PROJECT_NUMBER
  GCP_REGION          $REGION
그다음 GitHub Actions 의 Deploy 를 main 에서 한 번 돌리고, 끝나면 첫 관리자를 만들어요.
  bash scripts/gcp-install-admin.sh $PROJECT
DONE
