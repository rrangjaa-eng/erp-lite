#!/usr/bin/env bash
# 첫 관리자 만들기: 첫 배포 뒤 Cloud Shell 에서 한 번.
#   bash scripts/gcp-install-admin.sh <프로젝트 id>
# 비밀번호는 화면에 안 보이게 받아 임시 비밀에 넣고, 끝나면(실패해도) 지운다.
set -euo pipefail
export CLOUDSDK_CORE_DISABLE_PROMPTS=1

PROJECT="${1:-}"
if [[ -z "$PROJECT" ]]; then
  echo "쓰는 법: bash scripts/gcp-install-admin.sh <프로젝트 id>" >&2
  exit 1
fi
REGION=asia-northeast3
JOB=erp-lite-install
TEMP_SECRET=erp-lite-first-password
RUN_SA="erp-lite-run@$PROJECT.iam.gserviceaccount.com"
g() { gcloud --project "$PROJECT" "$@"; }

image="$(g run services describe erp-lite --region "$REGION" \
  --format='value(spec.template.spec.containers[0].image)')"
if [[ "$image" != *"/$PROJECT/erp-lite/"* ]]; then
  echo "아직 배포 전이에요. GitHub Actions 의 Deploy 를 먼저 돌려 주세요." >&2
  exit 1
fi

read -r -p "회사 이름: " company
read -r -p "팀 이름: " team
read -r -p "관리자 이름: " admin_name
read -r -p "아이디(영문 소문자·숫자·._- 3~32자): " admin_login
read -r -p "시험용 직원·팀장·경영관리도 같은 비밀번호로 만들까요? [y/N] " trial
# 아래 gcloud 값 목록의 구분 글자다.
if [[ "$company$team$admin_name$admin_login" == *"~"* ]]; then
  echo "~ 글자는 쓸 수 없어요." >&2
  exit 1
fi
IFS= read -r -s -p "첫 비밀번호(8~128자): " password
echo
IFS= read -r -s -p "한 번 더: " again
echo
if [[ "$password" != "$again" || ${#password} -lt 8 || ${#password} -gt 128 ]]; then
  echo "두 번이 같고 8~128자여야 해요." >&2
  exit 1
fi

cleanup() {
  g run jobs delete "$JOB" --region "$REGION" >/dev/null 2>&1 || true
  if g secrets describe "$TEMP_SECRET" >/dev/null 2>&1; then
    g secrets delete "$TEMP_SECRET" >/dev/null ||
      echo "임시 비밀 $TEMP_SECRET 을 지우지 못했어요. Secret Manager 에서 지워 주세요." >&2
  fi
}
trap cleanup EXIT

g secrets describe "$TEMP_SECRET" >/dev/null 2>&1 ||
  g secrets create "$TEMP_SECRET" --replication-policy automatic >/dev/null
printf '%s' "$password" | g secrets versions add "$TEMP_SECRET" --data-file=- >/dev/null
unset password again
g secrets add-iam-policy-binding "$TEMP_SECRET" \
  --member "serviceAccount:$RUN_SA" --role roles/secretmanager.secretAccessor >/dev/null

flag=""
[[ "$trial" == [yY] ]] && flag="--trial"
# Cloud Run 작업에는 표준 입력이 없어, 컨테이너 안에서 비밀 값을 admin:install 의 입력으로 넘긴다.
# shellcheck disable=SC2016 # 변수는 컨테이너 안에서 풀린다.
run='printf "%s\n%s\n" "$INSTALL_SECRET" "$FIRST_PASSWORD" | pnpm admin:install --company "$COMPANY" --team "$TEAM" --admin "$ADMIN_NAME" --login "$ADMIN_LOGIN" $TRIAL_FLAG'
if ! g run jobs deploy "$JOB" --region "$REGION" --image "$image" --service-account "$RUN_SA" \
  --set-cloudsql-instances "$PROJECT:$REGION:erp-lite-db" \
  --set-secrets "DATABASE_URL=erp-lite-database-url:latest,INSTALL_SECRET=erp-lite-install-secret:latest,FIRST_PASSWORD=$TEMP_SECRET:latest" \
  --set-env-vars "^~^COMPANY=$company~TEAM=$team~ADMIN_NAME=$admin_name~ADMIN_LOGIN=$admin_login~TRIAL_FLAG=$flag" \
  --command sh --args "^~^-c~$run" --max-retries 0 --execute-now --wait; then
  echo "실패했어요. 까닭은 로그에 있어요(이미 설치했으면 ALREADY_INSTALLED):" >&2
  echo "  gcloud logging read 'resource.labels.job_name=$JOB' --project $PROJECT --freshness 10m --format 'value(textPayload)'" >&2
  exit 1
fi

g run services describe erp-lite --region "$REGION" --format='value(status.url)'
echo "위 주소에서 방금 아이디로 들어가 보세요."
