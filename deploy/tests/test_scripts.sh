#!/usr/bin/env bash
# 对部署 Shell、Compose、Nginx、运维巡检与受控清理执行只读回归测试。
set -Eeuo pipefail

cd "$(dirname "$0")/.."

# 断言文件包含指定固定文本。
# 参数: $1 文件；$2 固定文本。
# 返回: 命中时 0，否则退出 1。
assert_contains() {
  local file="$1"
  local expected="$2"
  grep -Fq -- "$expected" "$file" || {
    printf '缺少预期文本: %s -> %s\n' "$file" "$expected" >&2
    exit 1
  }
}

# 断言文件不包含指定固定文本。
# 参数: $1 文件；$2 不应出现的固定文本。
# 返回: 未命中时 0，否则退出 1。
assert_not_contains() {
  local file="$1"
  local unexpected="$2"
  if grep -Fq -- "$unexpected" "$file"; then
    printf '发现禁止文本: %s -> %s\n' "$file" "$unexpected" >&2
    exit 1
  fi
}

# 产品版本使用三段式语义版本，且每段最多三位数。
run_app_version_validation() {
  local common_file="$PWD/lib/common.sh" version output_file
  output_file="$(mktemp)"
  for version in 0.0.0 4.1.2 4.1.999 999.999.999; do
    bash -c 'source "$1"; validate_app_version "$2"' _ "$common_file" "$version" \
      || { rm -f "$output_file"; printf '合法版本被拒绝: %s\n' "$version" >&2; exit 1; }
  done
  for version in 4.1.1000 1000.1.2 4.1000.2 01.2.3 4.1 4.1.2.3; do
    if bash -c 'source "$1"; validate_app_version "$2"' _ "$common_file" "$version" > "$output_file" 2>&1; then
      rm -f "$output_file"
      printf '非法版本被接受: %s\n' "$version" >&2
      exit 1
    fi
  done
  rm -f "$output_file"
}

# 缺少 dotenv 时，UTF-8 locale 下中文标点不能扩展成未绑定 Bash 变量。
# 参数: $1 测试根目录。
# 返回: 得到可读错误时返回 0。
run_compose_environment_missing_file_locale() {
  local workspace="$1/missing-env-locale" output_file="$1/missing-env-locale.log"
  local common_file="$(pwd)/lib/common.sh"
  mkdir -p "$workspace"
  if (
    cd "$workspace" &&
    LC_ALL=en_US.UTF-8 DEPLOY_ENV_FILE=.missing bash -u -c \
      'source "$1"; validate_compose_environment' _ "$common_file"
  ) > "$output_file" 2>&1; then
    printf '缺少 dotenv 时部署预检未失败关闭\n' >&2
    exit 1
  fi
  assert_contains "$output_file" '缺少 deploy/.missing，请从 .env.example 创建并填写安全值'
}

# 输出文件 SHA-256，兼容 GNU/Linux 和 macOS。
# 参数: $1 文件。
# 返回: 摘要计算成功时返回 0。
file_sha256() {
  local file="$1"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$file" | cut -d' ' -f1
  else
    shasum -a 256 "$file" | cut -d' ' -f1
  fi
}

file_sha256_or_missing() {
  local file="$1"
  if [[ -f "$file" ]]; then
    file_sha256 "$file"
  else
    printf 'missing'
  fi
}

# 写入通过生产强度门禁的独立 MySQL 测试凭据。
# 参数: $1 目标 dotenv 路径。
# 返回: 写入成功时返回 0。
write_strong_database_test_env() {
  local target="$1"
  cat > "$target" <<'ENV'
APP_DOMAIN=example.test
MYSQL_ROOT_PASSWORD=RootCredentialForTests2026Alpha01
MYSQL_PASSWORD=AppCredentialForTests2026Beta002
ENV
}

# 为部署事务替身准备可读 TLS 与可写 ACME webroot。
# 参数: $1 为 deploy 目录。
# 返回: fixture 创建成功时返回 0。
write_frontend_tls_test_assets() {
  local deploy_dir="$1"
  mkdir -p "$deploy_dir/certbot/conf/live/example.test" "$deploy_dir/certbot/www"
  printf 'test certificate\n' > "$deploy_dir/certbot/conf/live/example.test/fullchain.pem"
  printf 'test private key\n' > "$deploy_dir/certbot/conf/live/example.test/privkey.pem"
}

# 验证 TLS 持久化挂载正例与证书/webroot 缺失拒绝分支。
# 参数: $1 测试根目录。
# 返回: 所有断言通过时返回 0。
run_frontend_tls_asset_validation() {
  local workspace="$1/frontend-tls" env_file="$1/frontend-tls/.env" output_file="$1/frontend-tls/output.log"
  local common_file="$(pwd)/lib/common.sh"
  mkdir -p "$workspace"
  write_strong_database_test_env "$env_file"
  write_frontend_tls_test_assets "$workspace"
  (cd "$workspace" && source "$common_file" && assert_frontend_tls_assets "$env_file")

  cat >> "$env_file" <<'ENV'
CERTBOT_CONF_DIR=./missing-conf
CERTBOT_WEBROOT_DIR=./certbot/www
ENV
  if (cd "$workspace" && source "$common_file" && assert_frontend_tls_assets "$env_file") > "$output_file" 2>&1; then
    printf 'TLS 挂载预检接受了缺失证书目录\n' >&2
    exit 1
  fi
  assert_contains "$output_file" 'Frontend TLS 证书不可读或缺失'

  cat > "$env_file" <<'ENV'
APP_DOMAIN=example.test
CERTBOT_CONF_DIR=./certbot/conf
CERTBOT_WEBROOT_DIR=./missing-webroot
ENV
  if (cd "$workspace" && source "$common_file" && assert_frontend_tls_assets "$env_file") > "$output_file" 2>&1; then
    printf 'TLS 挂载预检接受了缺失 ACME webroot\n' >&2
    exit 1
  fi
  assert_contains "$output_file" 'ACME webroot 不存在或不可写'
}

# 动态验证数据库凭据门禁的通过与拒绝分支。
# 参数: $1 测试根目录。
# 返回: 所有边界断言符合预期时返回 0。
run_database_credential_validation() {
  local workspace="$1/database-credentials"
  local env_file="$workspace/deploy.env"
  local output_file="$workspace/output.log"

  mkdir -p "$workspace"
  write_strong_database_test_env "$env_file"
  bash -c 'source ./lib/common.sh; validate_database_credentials "$1"' _ \
    "$env_file" > "$output_file" 2>&1

  cat > "$env_file" <<'ENV'
MYSQL_ROOT_PASSWORD=ShortRoot1A
MYSQL_PASSWORD=AppCredentialForTests2026Beta002
ENV
  if bash -c 'source ./lib/common.sh; validate_database_credentials "$1"' _ \
    "$env_file" > "$output_file" 2>&1; then
    printf '数据库凭据门禁未拒绝短 root 密码\n' >&2
    exit 1
  fi
  assert_contains "$output_file" 'MYSQL_ROOT_PASSWORD 必须至少 32 个字符'

  cat > "$env_file" <<'ENV'
MYSQL_ROOT_PASSWORD=ShortRoot1A # ThisCommentCannotMakeTheResolvedCredentialStrong2026
MYSQL_PASSWORD=AppCredentialForTests2026Beta002
ENV
  if bash -c 'source ./lib/common.sh; validate_database_credentials "$1"' _ \
    "$env_file" > "$output_file" 2>&1; then
    printf '数据库凭据门禁接受了用行尾注释伪装的短 root 密码\n' >&2
    exit 1
  fi
  assert_contains "$output_file" 'MYSQL_ROOT_PASSWORD 必须至少 32 个字符'

  cat > "$env_file" <<'ENV'
MYSQL_ROOT_PASSWORD=ShortRoot1A${PRISM_TEST_CREDENTIAL_PADDING_NOT_SET:-}
MYSQL_PASSWORD=AppCredentialForTests2026Beta002
ENV
  if bash -c 'source ./lib/common.sh; validate_database_credentials "$1"' _ \
    "$env_file" > "$output_file" 2>&1; then
    printf '数据库凭据门禁接受了用未设置变量插值伪装的短 root 密码\n' >&2
    exit 1
  fi
  assert_contains "$output_file" 'MYSQL_ROOT_PASSWORD 必须至少 32 个字符'

  cat > "$env_file" <<'ENV'
MYSQL_ROOT_PASSWORD=ROOTCREDENTIALFORTESTS2026ALPHA0001
MYSQL_PASSWORD=AppCredentialForTests2026Beta002
ENV
  if bash -c 'source ./lib/common.sh; validate_database_credentials "$1"' _ \
    "$env_file" > "$output_file" 2>&1; then
    printf '数据库凭据门禁未拒绝字符类别不足的 root 密码\n' >&2
    exit 1
  fi
  assert_contains "$output_file" 'MYSQL_ROOT_PASSWORD 必须包含至少三类字符'

  cat > "$env_file" <<'ENV'
MYSQL_ROOT_PASSWORD=RootCredentialForTests2026Alpha01
MYSQL_PASSWORD=ShortApp1A
ENV
  if bash -c 'source ./lib/common.sh; validate_database_credentials "$1"' _ \
    "$env_file" > "$output_file" 2>&1; then
    printf '数据库凭据门禁未拒绝短应用密码\n' >&2
    exit 1
  fi
  assert_contains "$output_file" 'MYSQL_PASSWORD 必须至少 32 个字符'

  cat > "$env_file" <<'ENV'
MYSQL_ROOT_PASSWORD=RootCredentialForTests2026Alpha01
MYSQL_PASSWORD=APPCREDENTIALFORTESTS2026BETA00002
ENV
  if bash -c 'source ./lib/common.sh; validate_database_credentials "$1"' _ \
    "$env_file" > "$output_file" 2>&1; then
    printf '数据库凭据门禁未拒绝字符类别不足的应用密码\n' >&2
    exit 1
  fi
  assert_contains "$output_file" 'MYSQL_PASSWORD 必须包含至少三类字符'

  cat > "$env_file" <<'ENV'
MYSQL_PASSWORD=AppCredentialForTests2026Beta002
ENV
  if bash -c 'source ./lib/common.sh; validate_database_credentials "$1"' _ \
    "$env_file" > "$output_file" 2>&1; then
    printf '数据库凭据门禁未拒绝缺失的 root 密码\n' >&2
    exit 1
  fi
  assert_contains "$output_file" 'MYSQL_ROOT_PASSWORD 必须至少 32 个字符'

  cat > "$env_file" <<'ENV'
MYSQL_ROOT_PASSWORD=RootCredentialForTests2026Alpha01
ENV
  if bash -c 'source ./lib/common.sh; validate_database_credentials "$1"' _ \
    "$env_file" > "$output_file" 2>&1; then
    printf '数据库凭据门禁未拒绝缺失的应用密码\n' >&2
    exit 1
  fi
  assert_contains "$output_file" 'MYSQL_PASSWORD 必须至少 32 个字符'

  cat > "$env_file" <<'ENV'
MYSQL_ROOT_PASSWORD=SharedCredentialForTests2026Alpha01
MYSQL_PASSWORD=SharedCredentialForTests2026Alpha01
ENV
  if bash -c 'source ./lib/common.sh; validate_database_credentials "$1"' _ \
    "$env_file" > "$output_file" 2>&1; then
    printf '数据库凭据门禁未拒绝 root 与应用账号共用密码\n' >&2
    exit 1
  fi
  assert_contains "$output_file" 'MySQL root 与应用账号不得共用密码'
}

# 清理测试临时目录。
# 参数: 无。
# 返回: 始终返回 0。
cleanup_test_workspace() {
  [[ "${PRISM_KEEP_TEST_ARTIFACTS:-0}" != "1" ]] || return 0
  [[ -z "${test_root:-}" ]] || rm -rf "$test_root"
}

write_release_fake_docker() {
  cat > "$1" <<'SCRIPT'
#!/usr/bin/env bash
set -eu
printf '%s | release=%s version=%s backend=%s frontend=%s\n' "$*" "${APP_RELEASE:-unset}" "${APP_VERSION:-unset}" "${BACKEND_RELEASE:-unset}" "${FRONTEND_RELEASE:-unset}" >> "${FAKE_DOCKER_LOG:?}"
release_sha="${FAKE_RELEASE_SHA:-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}"
release_version="${FAKE_RELEASE_VERSION:-3.8.2}"
alembic_revision="${FAKE_ALEMBIC_REVISION:-047_review_input_snapshot}"
  alembic_head="${FAKE_ALEMBIC_HEAD:-$alembic_revision}"
image_digit=1
case "$*" in
  *bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb*) release_sha=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb; release_version="${FAKE_TARGET_VERSION:-3.8.4}"; image_digit=3 ;;
esac
case "$*" in *prism-frontend*) image_digit=$((image_digit + 1)) ;; esac
image_id="sha256:$(printf '%064d' 0 | tr 0 "$image_digit")"
case "${1:-}" in
  info)
    printf '%s\n' "${FAKE_RELEASE_WORKSPACE:?}" ;;
  compose)
    shift
    env_file="${DEPLOY_ENV_FILE:-.env}"
    if [[ "${1:-}" == --env-file ]]; then env_file="$2"; shift 2; fi
    case "${1:-}" in
      version) echo 'Docker Compose version v2.fake' ;;
      config)
        case "${2:-}" in
          --environment)
            for key in MYSQL_ROOT_PASSWORD MYSQL_PASSWORD APP_RELEASE APP_VERSION BACKEND_RELEASE FRONTEND_RELEASE; do
              value="$(awk -F= -v key="$key" '$1==key {value=substr($0,index($0,"=")+1)} END {print value}' "$env_file")"
              if [[ -n "${!key:-}" ]]; then value="${!key}"; fi
              [[ -z "$value" ]] || printf '%s=%s\n' "$key" "$value"
            done ;;
          --images)
            for key in BACKEND_RELEASE FRONTEND_RELEASE; do
              value="$(awk -F= -v key="$key" '$1==key {value=$2} END {print value}' "$env_file")"
              [[ -z "${!key:-}" ]] || value="${!key}"
              repository=prism-backend
              [[ "$key" != FRONTEND_RELEASE ]] || repository=prism-frontend
              printf '%s:%s\n' "$repository" "${value:-local}"
            done ;;
        esac ;;
      ps)
        service="${*: -1}"
        if [[ "$service" == backend && "$*" == *'--status running'* ]]; then
          if [[ "${FAKE_CHAT_AUTHORITY_STOP_VERIFY_FAIL:-0}" == 1 || ! -f "${FAKE_RELEASE_WORKSPACE:?}/stopped" ]]; then
            printf 'cid-backend\n'
          fi
          exit 0
        fi
        if [[ "$service" == backend && -f "${FAKE_RELEASE_WORKSPACE:?}/stopped" && "$*" != *'-a'* ]]; then exit 0; fi
        printf 'cid-%s\n' "$service" ;;
      stop) touch "${FAKE_RELEASE_WORKSPACE:?}/stopped" ;;
      up) rm -f "${FAKE_RELEASE_WORKSPACE:?}/stopped" ;;
      build) : ;;
      exec)
        case "$*" in
          *'prism_wallet_subscription_schema'*)
            wallet_shape=absent
            if [[ -n "${FAKE_WALLET_SCHEMA_FILE:-}" && -f "$FAKE_WALLET_SCHEMA_FILE" ]]; then
              IFS= read -r wallet_shape < "$FAKE_WALLET_SCHEMA_FILE"
            fi
            case "$wallet_shape" in
              absent) printf '{"tables":[],"base":["billing_order","billing_credit_batch"],"columns":[],"indexes":[],"checks":[]}\n' ;;
              missing_base) printf '{"tables":[],"base":["billing_order"],"columns":[],"indexes":[],"checks":[]}\n' ;;
              complete) cat "${FAKE_WALLET_COMPLETE_FIXTURE:?}" ;;
              partial) printf '{"tables":[{}],"base":[],"columns":[],"indexes":[],"checks":[]}\n' ;;
              *) exit 79 ;;
            esac ;;
          *'prism_wallet_refund_data'*) printf '000\n' ;;
          *'prism_wallet_subscription_data'*)
            if [[ -n "${FAKE_WALLET_DATA_FILE:-}" ]]; then
              cat "$FAKE_WALLET_DATA_FILE"
            else
              printf '00000\n'
            fi ;;
          *'prism_billing_evidence_schema'*)
            evidence_state="${FAKE_BILLING_EVIDENCE_SCHEMA_STATE:-absent}"
            if [[ -n "${FAKE_BILLING_EVIDENCE_SCHEMA_FILE:-}" && -f "$FAKE_BILLING_EVIDENCE_SCHEMA_FILE" ]]; then
              IFS= read -r evidence_state < "$FAKE_BILLING_EVIDENCE_SCHEMA_FILE"
            fi
            case "$evidence_state" in
              absent) printf '{"table_count":1,"columns":[],"checks":[]}\n' ;;
              complete) cat "${FAKE_BILLING_EVIDENCE_COMPLETE_FIXTURE:?}" ;;
              partial) printf '{"table_count":1,"columns":[{}],"checks":[]}\n' ;;
              invalid) exit 71 ;;
            esac ;;
          *'prism_chat_authority_schema'*)
            chat_state="${FAKE_CHAT_AUTHORITY_SCHEMA_STATE:-absent}"
            if [[ -n "${FAKE_CHAT_AUTHORITY_SCHEMA_FILE:-}" && -f "$FAKE_CHAT_AUTHORITY_SCHEMA_FILE" ]]; then
              IFS= read -r chat_state < "$FAKE_CHAT_AUTHORITY_SCHEMA_FILE"
            fi
            case "$chat_state" in
              absent) printf '{"column_count":0,"triggers":[]}\n' ;;
              complete) cat "${FAKE_CHAT_AUTHORITY_COMPLETE_FIXTURE:?}" ;;
              partial) printf '{"column_count":1,"triggers":[]}\n' ;;
              invalid) printf 'unknown\n' ;;
            esac ;;
          *'prism_checkpoint_schema'*)
            [[ "${FAKE_CHECKPOINT_DB_FAILURE:-0}" != 1 ]] || exit 71
            if [[ "${FAKE_CHECKPOINT_SCHEMA_UNKNOWN:-0}" == 1 ]]; then echo unknown; else printf '%s\t1\t1\n' "${FAKE_CHECKPOINT_SCHEMA:-0}"; fi ;;
          *'prism_checkpoint_references'*)
            [[ "${FAKE_CHECKPOINT_DB_FAILURE:-0}" != 1 ]] || exit 71
            printf '%s\t%s\n' "${FAKE_CHECKPOINT_INVALID:-0}" "${FAKE_CHECKPOINT_REFERENCE:-0}" ;;
          *'printf "%s" "$MYSQL_DATABASE"'*) printf 'code_review' ;;
          *'SELECT version_num'*)
            if [[ -n "${FAKE_ALEMBIC_CURRENT_ROWS:-}" ]]; then
              printf '%s\n' "$FAKE_ALEMBIC_CURRENT_ROWS"
            elif [[ -n "${FAKE_DB_REVISION_FILE:-}" && -f "$FAKE_DB_REVISION_FILE" ]]; then
              cat "$FAKE_DB_REVISION_FILE"
            else
              echo "$alembic_revision"
            fi ;;
          *'alembic heads'*) echo "$alembic_head (head)" ;;
          *'--max-allowed-packet'*)
            cat >/dev/null
            if [[ "${FAKE_RELEASE_MODE:-}" == restore_import_failure ]]; then
              import_count=0
              [[ ! -f "${FAKE_RESTORE_STATE:?}" ]] || read -r import_count < "$FAKE_RESTORE_STATE"
              import_count=$((import_count + 1))
              printf '%s\n' "$import_count" > "$FAKE_RESTORE_STATE"
              [[ "$import_count" != 1 ]] || exit 42
            fi ;;
        esac ;;
      run)
        case "$*" in
          *'alembic heads'*) echo "$alembic_head (head)" ;;
          *'alembic current'*)
            if [[ -n "${FAKE_DB_REVISION_FILE:-}" && -f "$FAKE_DB_REVISION_FILE" ]]; then
              cat "$FAKE_DB_REVISION_FILE"
            else
              echo "$alembic_revision"
            fi ;;
        esac ;;
    esac ;;
  image)
    [[ "${2:-}" == inspect ]] || exit 0
    [[ "${FAKE_RELEASE_MODE:-}" != missing_image ]] || exit 1
    case "$*" in
      *org.opencontainers.image.revision*)
        [[ "${FAKE_RELEASE_MODE:-}" != no_evidence && "${FAKE_RELEASE_MODE:-}" != git_evidence ]] || exit 0
        if [[ "${FAKE_RELEASE_MODE:-}" == wrong_revision ]]; then echo cccccccccccccccccccccccccccccccccccccccc; else echo "$release_sha"; fi ;;
      *org.opencontainers.image.version*)
        [[ "${FAKE_RELEASE_MODE:-}" != no_evidence && "${FAKE_RELEASE_MODE:-}" != git_evidence ]] || exit 0
        if [[ "${FAKE_RELEASE_MODE:-}" == conflicting_labels && "$*" == *prism-frontend* ]]; then echo 8.8.8; else echo "$release_version"; fi ;;
      *) echo "$image_id" ;;
    esac ;;
  inspect)
    case "$*" in
      *'{{.State.Status}}'*)
        if [[ "$*" == *cid-backend* && -f "${FAKE_RELEASE_WORKSPACE:?}/stopped" ]]; then
          echo exited
        else
          echo running
        fi ;;
      *'com.docker.compose.service'*)
        case "$*" in *cid-backend*) echo backend ;; *cid-frontend*) echo frontend ;; *) exit 1 ;; esac ;;
      *'com.docker.compose.oneoff'*)
        if [[ "$*" == *cid-backend* && "${FAKE_RELEASE_MODE:-}" == stopped_release_oneoff ]]; then
          echo True
        else
          echo False
        fi ;;
      *'{{.Image}}'*)
        case "$*" in *frontend*) printf 'sha256:%064d\n' 0 | tr 0 2 ;; *) printf 'sha256:%064d\n' 0 | tr 0 1 ;; esac ;;
      *'{{.Config.Image}}'*)
        case "$*" in *frontend*) echo "prism-frontend:$release_sha" ;; *) echo "prism-backend:$release_sha" ;; esac ;;
      *'.Config.Env'*)
        if [[ "${FAKE_RELEASE_MODE:-}" == running_drift ]]; then echo APP_RELEASE=cccccccccccccccccccccccccccccccccccccccc; else echo "APP_RELEASE=$release_sha"; fi
        echo "APP_VERSION=$release_version" ;;
      *) echo healthy ;;
    esac ;;
  run)
    case "$*" in
      *'--entrypoint python'* )
        probe_body="$(cat)"
        if [[ "$*" == *--wallet-reader ]]; then
          if [[ "$*" == *"$(printf '%064d' 0 | tr 0 3)"* ]]; then
            printf '%s\n' "${FAKE_WALLET_TARGET_MODE:-legacy}"
          else
            printf '%s\n' "${FAKE_WALLET_OLD_MODE:-legacy}"
          fi
        elif [[ "$probe_body" == *'Check pinned, reviewed 121 evidence reader'* ]]; then
          [[ "${FAKE_BILLING_EVIDENCE_PROBE_FAILURE:-0}" != 1 ]] || exit 76
          if [[ -n "${FAKE_BILLING_OLD_IMAGE_ID:-}" && "$*" == *"$FAKE_BILLING_OLD_IMAGE_ID"* ]]; then
            printf '%s\n' "${FAKE_BILLING_OLD_CAPABILITY:-unsupported}"
          else
            printf '%s\n' "${FAKE_BILLING_EVIDENCE_CAPABILITY:-supported}"
          fi
        elif [[ "$probe_body" == *'Probe the Xiaoling F2 authority contract'* ]]; then
          printf '%s\n' 'xiaoling_f2_probe_invoked' >> "${FAKE_DOCKER_LOG:?FAKE_DOCKER_LOG is required}"
          [[ "${FAKE_XIAOLING_F2_PROBE_FAILURE:-0}" != 1 ]] || exit 75
          if [[ -n "${FAKE_XIAOLING_F2_TARGET_IMAGE_ID:-}" && "$*" == *"$FAKE_XIAOLING_F2_TARGET_IMAGE_ID"* ]]; then
            printf '%s\n' "${FAKE_XIAOLING_F2_TARGET_CAPABILITY:-supported}"
          elif [[ -n "${FAKE_XIAOLING_F2_OLD_IMAGE_ID:-}" && "$*" == *"$FAKE_XIAOLING_F2_OLD_IMAGE_ID"* ]]; then
            printf '%s\n' "${FAKE_XIAOLING_F2_OLD_CAPABILITY:-unsupported}"
          else
            printf '%s\n' "${FAKE_XIAOLING_F2_CAPABILITY:-supported}"
          fi
        elif [[ "$probe_body" == *'119_chat_message_authority compatibility probe'* ]]; then
          [[ "${FAKE_CHAT_AUTHORITY_PROBE_FAILURE:-0}" != 1 ]] || exit 74
          if [[ "$*" == *"$(printf '%064d' 0 | tr 0 1)"* ]]; then
            printf '%s\n' "${FAKE_CHAT_OLD_CAPABILITY:-unsupported}"
          else
            printf '%s\n' "${FAKE_CHAT_NEW_CAPABILITY:-supported}"
          fi
        elif [[ "$probe_body" == *'member capability probe deadline'* ]]; then
          [[ "${FAKE_MEMBER_PROBE_FAILURE:-0}" != 1 ]] || exit 73
          printf '%s\n' "${FAKE_MEMBER_CAPABILITY:-supported}"
        else
          [[ "${FAKE_CHECKPOINT_PROBE_FAILURE:-0}" != 1 ]] || exit 72
          printf '%s\n' "${FAKE_CHECKPOINT_CAPABILITY:-unsupported}"
        fi ;;
      *'heads'*)
        [[ "${FAKE_RELEASE_MODE:-}" != invalid_heads ]] || exit 23
        echo "$alembic_head (head)" ;;
      *'current'*)
            if [[ -n "${FAKE_ALEMBIC_CURRENT_ROWS:-}" ]]; then
              printf '%s\n' "$FAKE_ALEMBIC_CURRENT_ROWS"
            elif [[ -n "${FAKE_DB_REVISION_FILE:-}" && -f "$FAKE_DB_REVISION_FILE" ]]; then
          cat "$FAKE_DB_REVISION_FILE"
        else
          echo "$alembic_revision"
        fi ;;
      *'upgrade head'*)
        if [[ "$alembic_head" == "124_wallet_subscription" ]]; then
          printf '%s\n' "$alembic_head" > "${FAKE_DB_REVISION_FILE:?}"
          printf 'complete\n' > "${FAKE_WALLET_SCHEMA_FILE:?}"
        fi
        if [[ "$alembic_head" == "121_billing_model_evidence" ]]; then
          [[ -z "${FAKE_DB_REVISION_FILE:-}" ]] || printf '%s\n' "$alembic_head" > "$FAKE_DB_REVISION_FILE"
          [[ -z "${FAKE_CHAT_AUTHORITY_SCHEMA_FILE:-}" ]] || printf 'complete\n' > "$FAKE_CHAT_AUTHORITY_SCHEMA_FILE"
          [[ -z "${FAKE_BILLING_EVIDENCE_SCHEMA_FILE:-}" ]] || printf 'complete\n' > "$FAKE_BILLING_EVIDENCE_SCHEMA_FILE"
        fi
        if [[ "$alembic_head" == "119_chat_message_authority" || "$alembic_head" == "120_chat_authority_fixture" ]]; then
          [[ -z "${FAKE_DB_REVISION_FILE:-}" ]] || printf '%s\n' "$alembic_head" > "$FAKE_DB_REVISION_FILE"
          [[ -z "${FAKE_CHAT_AUTHORITY_SCHEMA_FILE:-}" ]] || printf 'complete\n' > "$FAKE_CHAT_AUTHORITY_SCHEMA_FILE"
        fi ;;
    esac ;;
  *) echo 'unexpected fake Docker command' >&2; exit 96 ;;
esac
SCRIPT
  chmod +x "$1"
}

run_release_binding_case() {
  local test_case="$1"
  local workspace="$2"
  local previous_sha=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
  local current_sha=bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
  local output_file="$workspace/output.log"
  local docker_log="$workspace/docker.log"
  local status_code
  mkdir -p "$workspace/deploy/lib" "$workspace/bin" "$workspace/releases" "$workspace/backups" "$workspace/backend/alembic"
  cp lib/common.sh "$workspace/deploy/lib/common.sh"
  cp lib/unit_health.sh "$workspace/deploy/lib/unit_health.sh"
  [[ ! -f lib/checkpoint_compatibility.py ]] || cp lib/checkpoint_compatibility.py "$workspace/deploy/lib/"
  [[ ! -f lib/project_member_compatibility.py ]] || cp lib/project_member_compatibility.py "$workspace/deploy/lib/"
  [[ ! -f lib/chat_authority_compatibility.py ]] || cp lib/chat_authority_compatibility.py "$workspace/deploy/lib/"
  [[ ! -f lib/xiaoling_f2_compatibility.py ]] || cp lib/xiaoling_f2_compatibility.py "$workspace/deploy/lib/"
  [[ ! -f lib/chat_authority_schema_compatibility.py ]] || cp lib/chat_authority_schema_compatibility.py "$workspace/deploy/lib/"
  [[ ! -f lib/alembic_revision_compatibility.py ]] || cp lib/alembic_revision_compatibility.py "$workspace/deploy/lib/"
  cp lib/billing_evidence_compatibility.py lib/billing_evidence_schema_compatibility.py lib/wallet_subscription_schema_compatibility.py "$workspace/deploy/lib/"
  cp -R ../backend/alembic/versions "$workspace/backend/alembic/"
  python3 "$workspace/deploy/lib/chat_authority_schema_compatibility.py" \
    "$workspace/backend/alembic/versions/119_chat_message_authority.py" --fixture \
    > "$workspace/chat-authority-complete-schema.json"
  cp restore.sh rollback.sh ops-check.sh "$workspace/deploy/"
  write_strong_database_test_env "$workspace/deploy/.env"
  cat >> "$workspace/deploy/.env" <<ENV
APP_RELEASE=$previous_sha
APP_VERSION=3.8.2
BACKEND_RELEASE=$previous_sha
FRONTEND_RELEASE=$previous_sha
ENV
  cat > "$workspace/releases/current.env" <<STATE
RELEASE_SHA=$previous_sha
APP_VERSION=3.8.2
BACKEND_RELEASE=$previous_sha
FRONTEND_RELEASE=$previous_sha
BACKUP_FILE=none
ALEMBIC_REVISION=047_review_input_snapshot
TARGET=all
STATE
  cp "$workspace/releases/current.env" "$workspace/releases/previous.env"
  printf 'CREATE TABLE restored(id INT);\n' | gzip -c > "$workspace/backups/target.sql.gz"
  printf '%s  %s\n' "$(file_sha256 "$workspace/backups/target.sql.gz")" target.sql.gz > "$workspace/backups/target.sql.gz.sha256"
  cp "$workspace/backups/target.sql.gz" "$workspace/backups/code_review_fixture.sql.gz"
  cp "$workspace/backups/target.sql.gz.sha256" "$workspace/backups/code_review_fixture.sql.gz.sha256"
  cat > "$workspace/deploy/verify-backup.sh" <<'SCRIPT'
#!/usr/bin/env bash
printf 'verify\n' >> "${FAKE_DOCKER_LOG:?}"
SCRIPT
  cat > "$workspace/deploy/backup.sh" <<'SCRIPT'
#!/usr/bin/env bash
printf '%s\n' "${FAKE_RELEASE_WORKSPACE:?}/backups/target.sql.gz"
SCRIPT
  write_release_fake_docker "$workspace/bin/docker"
  write_fake_df "$workspace/bin/df"
  cat > "$workspace/bin/curl" <<'SCRIPT'
#!/usr/bin/env bash
set -eu
case "$*" in
  *healthz*) printf '{"status":"ok","version":"%s","release":"%s"}' "${APP_VERSION:-3.8.2}" "${APP_RELEASE:-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}" ;;
  *readyz*) printf '{"status":"ready","version":"%s","release":"%s"}' "${APP_VERSION:-3.8.2}" "${APP_RELEASE:-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa}" ;;
  *http://*) printf 308 ;;
esac
SCRIPT
  cat > "$workspace/bin/git" <<'SCRIPT'
#!/usr/bin/env bash
set -eu
[[ "${FAKE_RELEASE_MODE:-}" == git_evidence ]] || exit 1
case "$*" in
  *show*aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:VERSION*) printf '3.8.2\n' ;;
  *) exit 1 ;;
esac
SCRIPT
  chmod +x "$workspace/deploy/"*.sh "$workspace/bin/"*
  export PATH="$workspace/bin:$PATH" FAKE_DOCKER_LOG="$docker_log" FAKE_RELEASE_WORKSPACE="$workspace"
  export RELEASE_STATE_DIR="$workspace/releases" DEPLOY_ENV_FILE=.env
  export FAKE_CHAT_AUTHORITY_COMPLETE_FIXTURE="$workspace/chat-authority-complete-schema.json"
  export MAINTENANCE_LOCK_DIR="$workspace/maintenance.lock" BACKEND_HEALTH_TIMEOUT=1 FRONTEND_HEALTH_TIMEOUT=1
  export BACKUP_DIR="$workspace/backups" OPS_MEMORY_MAX_PERCENT=100 OPS_MEMORY_CRITICAL_PERCENT=100
  unset APP_VERSION APP_RELEASE BACKEND_RELEASE FRONTEND_RELEASE
  : > "$docker_log"
  cd "$workspace/deploy"
  case "$test_case" in
    stopped_release_binding|stopped_release_oneoff)
      touch "$workspace/stopped"
      if [[ "$test_case" == stopped_release_oneoff ]]; then
        export FAKE_RELEASE_MODE=stopped_release_oneoff
        if APP_RELEASE="$previous_sha" APP_VERSION=3.8.2 \
          BOUND_BACKEND_IMAGE_ID="sha256:$(printf '%064d' 0 | tr 0 1)" \
          BOUND_FRONTEND_IMAGE_ID="sha256:$(printf '%064d' 0 | tr 0 2)" \
          bash -c 'source "$1"; assert_recorded_release_environment' _ "$PWD/lib/common.sh" > "$output_file" 2>&1; then
          echo 'Compose 一次性容器被错误接受为已停止发布容器' >&2; exit 1
        fi
        assert_contains "$output_file" '无法识别唯一的运行或已停止发布容器: backend'
      else
        APP_RELEASE="$previous_sha" APP_VERSION=3.8.2 \
          BOUND_BACKEND_IMAGE_ID="sha256:$(printf '%064d' 0 | tr 0 1)" \
          BOUND_FRONTEND_IMAGE_ID="sha256:$(printf '%064d' 0 | tr 0 2)" \
          bash -c 'source "$1"; assert_recorded_release_environment' _ "$PWD/lib/common.sh" > "$output_file"
        assert_contains "$docker_log" 'compose ps --all --quiet --status exited backend'
      fi ;;
    write_version)
      APP_VERSION=9.9.9 bash -c 'source lib/common.sh; write_release_state "$1" "$2" "$2" "$2" all none 047_review_input_snapshot 3.8.4' _ "$workspace/new.env" "$current_sha"
      assert_contains "$workspace/new.env" 'APP_VERSION=3.8.4' ;;
    legacy_labels|legacy_git|missing_evidence|conflicting_labels|wrong_revision|invalid_version|digest_changed)
      if [[ "$test_case" != invalid_version && "$test_case" != digest_changed ]]; then
        sed '/^APP_VERSION=/d' "$workspace/releases/current.env" > "$workspace/legacy.env"
      else
        cp "$workspace/releases/current.env" "$workspace/legacy.env"
      fi
      case "$test_case" in
        legacy_git) export FAKE_RELEASE_MODE=git_evidence ;;
        missing_evidence) export FAKE_RELEASE_MODE=no_evidence ;;
        conflicting_labels|wrong_revision) export FAKE_RELEASE_MODE="$test_case" ;;
        invalid_version) printf 'APP_VERSION=not-a-version\n' >> "$workspace/legacy.env" ;;
        digest_changed) printf 'BACKEND_IMAGE_ID=sha256:%064d\n' 0 >> "$workspace/legacy.env" ;;
      esac
      if [[ "$test_case" == legacy_labels || "$test_case" == legacy_git ]]; then
        APP_VERSION=9.9.9 bash -c 'source lib/common.sh; load_release_environment "$1"; printf "resolved=%s\n" "$APP_VERSION"' _ "$workspace/legacy.env" > "$output_file"
        assert_contains "$output_file" 'resolved=3.8.2'
      else
        if bash -c 'source lib/common.sh; load_release_environment "$1"' _ "$workspace/legacy.env" > "$output_file" 2>&1; then
          echo "不可信账本未被拒绝: $test_case" >&2; exit 1
        fi
      fi ;;
    ops_default_drift|ops_masked_drift|ops_running_drift|ops_consistent|ops_stopped_container)
      if [[ "$test_case" == ops_default_drift || "$test_case" == ops_masked_drift ]]; then
        printf 'APP_VERSION=1.0.0\nAPP_RELEASE=cccccccccccccccccccccccccccccccccccccccc\nBACKEND_RELEASE=cccccccccccccccccccccccccccccccccccccccc\nFRONTEND_RELEASE=cccccccccccccccccccccccccccccccccccccccc\n' >> .env
      fi
      if [[ "$test_case" == ops_masked_drift ]]; then export APP_VERSION=3.8.2 APP_RELEASE="$previous_sha" BACKEND_RELEASE="$previous_sha" FRONTEND_RELEASE="$previous_sha"; fi
      [[ "$test_case" != ops_running_drift ]] || export FAKE_RELEASE_MODE=running_drift
      [[ "$test_case" != ops_stopped_container ]] || touch "$workspace/stopped"
      status_code=0
      ./ops-check.sh > "$output_file" || status_code=$?
      python3 - "$output_file" "$test_case" "$status_code" <<'PY'
import json
import sys
with open(sys.argv[1], encoding="utf-8") as source:
    result = json.load(source)
if sys.argv[2] == "ops_consistent":
    assert result["checks"]["release"]["ok"] is True, result
    assert result["can_continue"] is True and sys.argv[3] == "0", result
else:
    assert sys.argv[3] == "1", result
    assert result["checks"]["release"]["ok"] is False, result
    assert "release" in result["blocking_checks"], result
    assert result["can_continue"] is False, result
PY
      assert_not_contains "$docker_log" 'compose up'
      assert_not_contains "$docker_log" 'DROP DATABASE' ;;
    restore_missing_image|restore_missing_evidence|restore_invalid_heads|restore_pinned_image)
      case "$test_case" in
        restore_missing_image) export FAKE_RELEASE_MODE=missing_image ;;
        restore_missing_evidence)
          sed '/^APP_VERSION=/d' "$workspace/releases/current.env" > "$workspace/releases/legacy.env"
          mv "$workspace/releases/legacy.env" "$workspace/releases/current.env"
          export FAKE_RELEASE_MODE=no_evidence ;;
        restore_invalid_heads) export FAKE_RELEASE_MODE=invalid_heads ;;
      esac
      status_code=0
      ./restore.sh "$workspace/backups/target.sql.gz" --confirm RESTORE_PRODUCTION --skip-safety-backup > "$output_file" 2>&1 || status_code=$?
      if [[ "$test_case" == restore_pinned_image ]]; then
        [[ "$status_code" == 0 ]] || { cat "$output_file"; exit 1; }
        assert_contains "$docker_log" 'compose stop backend'
        assert_contains "$docker_log" '--no-build --pull never backend'
        assert_contains "$docker_log" "sha256:$(printf '%064d' 0 | tr 0 1)"
        python3 - "$docker_log" <<'PY'
import sys
with open(sys.argv[1], encoding="utf-8") as source:
    entries = source.readlines()
stop_index = next(index for index, entry in enumerate(entries) if "compose stop backend" in entry)
restart_index = next(index for index, entry in enumerate(entries) if "compose up " in entry and "backend" in entry)
assert any("heads" in entry for entry in entries[:stop_index])
assert not any("compose ps -q backend" in entry for entry in entries[stop_index + 1:restart_index])
assert any("--network container:cid-mysql" in entry and "sha256:" + "1" * 64 in entry for entry in entries[stop_index + 1:])
PY
      else
        [[ "$status_code" != 0 ]] || { echo "恢复错误未被拒绝: $test_case" >&2; exit 1; }
        assert_not_contains "$docker_log" 'compose stop backend'
        assert_not_contains "$docker_log" 'DROP DATABASE'
        assert_not_contains "$docker_log" 'upgrade head'
      fi ;;
    rollback_internal_flag_no_lock_refused)
      status_code=0
      ./rollback.sh all --confirm ROLLBACK_APPLICATION --from-deploy-failure > "$output_file" 2>&1 || status_code=$?
      [[ "$status_code" != 0 ]] || { echo '手工传入内部标记仍可绕过维护锁' >&2; exit 1; }
      assert_contains "$output_file" '自动回滚缺少 deploy.sh 持有的维护锁'
      assert_not_contains "$docker_log" 'compose up '
      [[ ! -e "$MAINTENANCE_LOCK_DIR" ]] ;;
    rollback_internal_flag_parent_allowed)
      common_file="$PWD/lib/common.sh"
      bash -c '
        set -Eeuo pipefail
        source "$1"
        trap '\''release_directory_lock "$2"'\'' EXIT
        mkdir "$2"
        write_lock_owner "$2"
        ./rollback.sh all --confirm ROLLBACK_APPLICATION --from-deploy-failure
      ' deploy.sh "$common_file" "$MAINTENANCE_LOCK_DIR" > "$output_file" 2>&1
      assert_contains "$docker_log" "compose up -d --no-deps --no-build --pull never backend | release=$previous_sha"
      assert_contains "$workspace/releases/current.env" "RELEASE_SHA=$previous_sha"
      [[ ! -e "$MAINTENANCE_LOCK_DIR" ]] ;;
    rollback_version|rollback_legacy|rollback_missing_evidence)
      if [[ "$test_case" != rollback_version ]]; then
        sed '/^APP_VERSION=/d' "$workspace/releases/previous.env" > "$workspace/releases/legacy.env"
        mv "$workspace/releases/legacy.env" "$workspace/releases/previous.env"
      fi
      if [[ "$test_case" == rollback_missing_evidence ]]; then
        export FAKE_RELEASE_MODE=no_evidence
        if ./rollback.sh all --confirm ROLLBACK_APPLICATION > "$output_file" 2>&1; then
          echo '回滚缺少可信旧版本仍被放行' >&2
          exit 1
        fi
        assert_not_contains "$docker_log" 'compose up '
        assert_not_contains "$docker_log" 'compose build '
        return 0
      fi
      if [[ "$test_case" == rollback_version ]]; then
        sed -e "s/^APP_RELEASE=.*/APP_RELEASE=$current_sha/" \
          -e 's/^APP_VERSION=.*/APP_VERSION=3.8.4/' \
          -e "s/^BACKEND_RELEASE=.*/BACKEND_RELEASE=$current_sha/" \
          -e "s/^FRONTEND_RELEASE=.*/FRONTEND_RELEASE=$current_sha/" \
          "$workspace/deploy/.env" > "$workspace/deploy/new-default.env"
        mv "$workspace/deploy/new-default.env" "$workspace/deploy/.env"
      fi
      export APP_VERSION=3.8.4
      ./rollback.sh all --confirm ROLLBACK_APPLICATION > "$output_file" 2>&1
      assert_contains "$workspace/releases/current.env" 'APP_VERSION=3.8.2'
      if [[ "$test_case" == rollback_version ]]; then
        assert_contains "$workspace/deploy/.env" "APP_RELEASE=$previous_sha"
        assert_contains "$workspace/deploy/.env" 'APP_VERSION=3.8.2'
        assert_contains "$workspace/deploy/.env" "BACKEND_RELEASE=$previous_sha"
        assert_contains "$workspace/deploy/.env" "FRONTEND_RELEASE=$previous_sha"
        assert_contains "$docker_log" "compose up -d --no-deps --no-build --pull never decoy | release=$previous_sha version=3.8.2"
      fi
      assert_contains "$docker_log" "compose up -d --no-deps --no-build --pull never backend | release=$previous_sha version=3.8.2"
      assert_not_contains "$docker_log" "backend | release=$previous_sha version=3.8.4" ;;
    rollback_ledger_compatible|rollback_ledger_empty_old|rollback_ledger_written_old|rollback_ledger_reference_without_schema|rollback_ledger_invalid_json|rollback_ledger_probe_failure|rollback_ledger_probe_unknown|rollback_ledger_db_failure|rollback_ledger_schema_unknown|rollback_ledger_legacy|rollback_member_supported|rollback_member_old|rollback_member_unknown|rollback_member_probe_failure|rollback_chat_authority_compatible|rollback_chat_authority_old_refused|rollback_chat_authority_absent_119_aware_refused|rollback_chat_authority_partial_refused|rollback_chat_authority_revision_mismatch|rollback_chat_authority_schema_unknown|rollback_chat_authority_multiple_revisions|rollback_chat_authority_graph_invalid|rollback_f2_downgrade_refused|rollback_f2_capable_allowed|rollback_f2_initial_baseline_allowed|rollback_f2_activation_pending_refused|rollback_f2_activation_marker_symlink_refused|rollback_f2_current_state_missing_refused|rollback_f2_lock_state_refresh)
      local expected_success=0 state_before
      case "$test_case" in
        rollback_ledger_compatible) export FAKE_CHECKPOINT_SCHEMA=1 FAKE_CHECKPOINT_REFERENCE=1 FAKE_CHECKPOINT_CAPABILITY=supported; expected_success=1 ;;
        rollback_ledger_empty_old|rollback_ledger_written_old) export FAKE_CHECKPOINT_SCHEMA=1; [[ "$test_case" != rollback_ledger_written_old ]] || export FAKE_CHECKPOINT_REFERENCE=1 ;;
        rollback_ledger_reference_without_schema) export FAKE_CHECKPOINT_REFERENCE=1 FAKE_CHECKPOINT_CAPABILITY=supported ;;
        rollback_ledger_invalid_json) export FAKE_CHECKPOINT_INVALID=1 FAKE_CHECKPOINT_CAPABILITY=supported ;;
        rollback_ledger_probe_failure) export FAKE_CHECKPOINT_PROBE_FAILURE=1 ;;
        rollback_ledger_probe_unknown) export FAKE_CHECKPOINT_CAPABILITY=unknown ;;
        rollback_ledger_db_failure) export FAKE_CHECKPOINT_DB_FAILURE=1 FAKE_CHECKPOINT_CAPABILITY=supported ;;
        rollback_ledger_schema_unknown) export FAKE_CHECKPOINT_SCHEMA_UNKNOWN=1 FAKE_CHECKPOINT_CAPABILITY=supported ;;
        rollback_ledger_legacy) expected_success=1 ;;
        rollback_member_supported) export FAKE_MEMBER_CAPABILITY=supported; expected_success=1 ;;
        rollback_member_old) export FAKE_MEMBER_CAPABILITY=unsupported ;;
        rollback_member_unknown) export FAKE_MEMBER_CAPABILITY=unknown ;;
        rollback_member_probe_failure) export FAKE_MEMBER_PROBE_FAILURE=1 ;;
        rollback_chat_authority_compatible)
          export FAKE_ALEMBIC_REVISION=119_chat_message_authority
          export FAKE_CHAT_AUTHORITY_SCHEMA_STATE=complete FAKE_CHAT_OLD_CAPABILITY=supported
          expected_success=1 ;;
        rollback_chat_authority_old_refused)
          export FAKE_ALEMBIC_REVISION=119_chat_message_authority
          export FAKE_CHAT_AUTHORITY_SCHEMA_STATE=complete FAKE_CHAT_OLD_CAPABILITY=unsupported ;;
        rollback_chat_authority_absent_119_aware_refused)
          export FAKE_ALEMBIC_REVISION=118_clarification_authority
          export FAKE_CHAT_AUTHORITY_SCHEMA_STATE=absent FAKE_CHAT_OLD_CAPABILITY=supported ;;
        rollback_chat_authority_partial_refused)
          export FAKE_ALEMBIC_REVISION=118_clarification_authority
          export FAKE_CHAT_AUTHORITY_SCHEMA_STATE=partial ;;
        rollback_chat_authority_revision_mismatch)
          export FAKE_ALEMBIC_REVISION=119_chat_message_authority
          export FAKE_CHAT_AUTHORITY_SCHEMA_STATE=absent ;;
        rollback_chat_authority_schema_unknown)
          export FAKE_ALEMBIC_REVISION=118_clarification_authority
          export FAKE_CHAT_AUTHORITY_SCHEMA_STATE=invalid ;;
        rollback_chat_authority_multiple_revisions)
          export FAKE_ALEMBIC_REVISION=119_chat_message_authority
          export FAKE_CHAT_AUTHORITY_SCHEMA_STATE=complete
          export FAKE_ALEMBIC_CURRENT_ROWS=$'119_chat_message_authority\n118_clarification_authority' ;;
        rollback_chat_authority_graph_invalid)
          export FAKE_ALEMBIC_REVISION=119_chat_message_authority
          export FAKE_CHAT_AUTHORITY_SCHEMA_STATE=complete
          printf 'revision = (\n' > "$workspace/backend/alembic/versions/broken_graph_fixture.py" ;;
        rollback_f2_downgrade_refused)
          sed 's/^APP_VERSION=.*/APP_VERSION=4.1.49/' "$workspace/releases/current.env" > "$workspace/releases/current.new"
          mv "$workspace/releases/current.new" "$workspace/releases/current.env"
          sed 's/^APP_VERSION=.*/APP_VERSION=4.1.48/' "$workspace/releases/previous.env" > "$workspace/releases/previous.new"
          mv "$workspace/releases/previous.new" "$workspace/releases/previous.env"
          export FAKE_ALEMBIC_REVISION=119_chat_message_authority
          export FAKE_CHAT_AUTHORITY_SCHEMA_STATE=complete FAKE_CHAT_OLD_CAPABILITY=supported
          export FAKE_XIAOLING_F2_CAPABILITY=unsupported ;;
        rollback_f2_capable_allowed)
          sed 's/^APP_VERSION=.*/APP_VERSION=4.1.50/' "$workspace/releases/current.env" > "$workspace/releases/current.new"
          mv "$workspace/releases/current.new" "$workspace/releases/current.env"
          sed 's/^APP_VERSION=.*/APP_VERSION=4.1.49/' "$workspace/releases/previous.env" > "$workspace/releases/previous.new"
          mv "$workspace/releases/previous.new" "$workspace/releases/previous.env"
          export FAKE_ALEMBIC_REVISION=119_chat_message_authority
          export FAKE_CHAT_AUTHORITY_SCHEMA_STATE=complete FAKE_CHAT_OLD_CAPABILITY=supported
          export FAKE_XIAOLING_F2_CAPABILITY=supported
          expected_success=1 ;;
        rollback_f2_initial_baseline_allowed)
          sed 's/^APP_VERSION=.*/APP_VERSION=4.1.48/' "$workspace/releases/current.env" > "$workspace/releases/current.new"
          mv "$workspace/releases/current.new" "$workspace/releases/current.env"
          sed 's/^APP_VERSION=.*/APP_VERSION=4.1.47/' "$workspace/releases/previous.env" > "$workspace/releases/previous.new"
          mv "$workspace/releases/previous.new" "$workspace/releases/previous.env"
          export FAKE_ALEMBIC_REVISION=119_chat_message_authority
          export FAKE_CHAT_AUTHORITY_SCHEMA_STATE=complete FAKE_CHAT_OLD_CAPABILITY=supported
          expected_success=1 ;;
        rollback_f2_activation_pending_refused)
          sed 's/^APP_VERSION=.*/APP_VERSION=4.1.48/' "$workspace/releases/current.env" > "$workspace/releases/current.new"
          mv "$workspace/releases/current.new" "$workspace/releases/current.env"
          sed 's/^APP_VERSION=.*/APP_VERSION=4.1.48/' "$workspace/releases/previous.env" > "$workspace/releases/previous.new"
          mv "$workspace/releases/previous.new" "$workspace/releases/previous.env"
          printf 'APP_VERSION=4.1.49\nRELEASE_SHA=%s\n' "$current_sha" > "$workspace/releases/xiaoling-f2-activation.env"
          export FAKE_ALEMBIC_REVISION=119_chat_message_authority
          export FAKE_CHAT_AUTHORITY_SCHEMA_STATE=complete FAKE_CHAT_OLD_CAPABILITY=supported
          export FAKE_XIAOLING_F2_CAPABILITY=unsupported ;;
        rollback_f2_activation_marker_symlink_refused)
          sed 's/^APP_VERSION=.*/APP_VERSION=4.1.48/' "$workspace/releases/current.env" > "$workspace/releases/current.new"
          mv "$workspace/releases/current.new" "$workspace/releases/current.env"
          ln -s missing-marker-target "$workspace/releases/xiaoling-f2-activation.env" ;;
        rollback_f2_current_state_missing_refused)
          rm "$workspace/releases/current.env" ;;
        rollback_f2_lock_state_refresh)
          sed 's/^APP_VERSION=.*/APP_VERSION=4.1.48/' "$workspace/releases/current.env" > "$workspace/releases/current.new"
          mv "$workspace/releases/current.new" "$workspace/releases/current.env"
          sed 's/^APP_VERSION=.*/APP_VERSION=4.1.48/' "$workspace/releases/previous.env" > "$workspace/releases/previous.new"
          mv "$workspace/releases/previous.new" "$workspace/releases/previous.env"
          cat >> "$workspace/deploy/lib/common.sh" <<'SCRIPT'
acquire_directory_lock() {
  local current_file="${RELEASE_STATE_DIR:?}/current.env" current_tmp="${RELEASE_STATE_DIR:?}/current.lock-refresh"
  sed 's/^APP_VERSION=.*/APP_VERSION=4.1.49/' "$current_file" > "$current_tmp"
  mv "$current_tmp" "$current_file"
  rm -f "${RELEASE_STATE_DIR:?}/xiaoling-f2-activation.env"
}
SCRIPT
          export FAKE_ALEMBIC_REVISION=119_chat_message_authority
          export FAKE_CHAT_AUTHORITY_SCHEMA_STATE=complete FAKE_CHAT_OLD_CAPABILITY=supported
          export FAKE_XIAOLING_F2_CAPABILITY=unsupported ;;
      esac
      if [[ "$test_case" == rollback_f2_* ]]; then
        f2_target_version="$(sed -n 's/^APP_VERSION=//p' "$workspace/releases/previous.env")"
        export FAKE_RELEASE_VERSION="$f2_target_version"
        sed -e "s/^APP_RELEASE=.*/APP_RELEASE=$previous_sha/" \
          -e "s/^APP_VERSION=.*/APP_VERSION=$f2_target_version/" \
          -e "s/^BACKEND_RELEASE=.*/BACKEND_RELEASE=$previous_sha/" \
          -e "s/^FRONTEND_RELEASE=.*/FRONTEND_RELEASE=$previous_sha/" \
          "$workspace/deploy/.env" > "$workspace/deploy/f2-default.env"
        mv "$workspace/deploy/f2-default.env" "$workspace/deploy/.env"
      fi
      printf 'pending fixture\n' > "$workspace/releases/pending.env"
      state_before="$(file_sha256_or_missing "$workspace/releases/current.env")/$(file_sha256 "$workspace/releases/previous.env")/$(file_sha256 "$workspace/releases/pending.env")"
      status_code=0
      ./rollback.sh all --confirm ROLLBACK_APPLICATION > "$output_file" 2>&1 || status_code=$?
      if [[ "$expected_success" == 1 ]]; then
        [[ "$status_code" == 0 ]] || { cat "$output_file"; exit 1; }
        assert_contains "$docker_log" 'compose up -d --no-deps --no-build --pull never backend'
        assert_contains "$docker_log" 'prism_checkpoint_schema'
        assert_contains "$docker_log" 'prism_checkpoint_references'
        assert_contains "$docker_log" '--network none --read-only --cap-drop ALL --security-opt no-new-privileges --entrypoint python sha256:'
        assert_not_contains "$docker_log" '--env-file .env -'
        if [[ "$test_case" == rollback_chat_authority_compatible ]]; then
          assert_contains "$docker_log" 'prism_chat_authority_schema'
          assert_contains "$docker_log" '--entrypoint python sha256:'
          assert_contains "$output_file" '小菱权限快照回滚门通过(schema=complete, revision=119_chat_message_authority)'
        fi
        if [[ "$test_case" == rollback_f2_capable_allowed ]]; then
          assert_contains "$output_file" '小菱 F2 回滚行为门通过(reader=supported, current_version=4.1.50)'
          assert_contains "$docker_log" 'xiaoling_f2_probe_invoked'
        elif [[ "$test_case" == rollback_f2_initial_baseline_allowed ]]; then
          assert_not_contains "$docker_log" 'xiaoling_f2_probe_invoked'
        elif [[ "$test_case" == rollback_f2_activation_pending_refused ]]; then
          assert_contains "$docker_log" 'xiaoling_f2_probe_invoked'
          assert_contains "$output_file" '当前发布已启用或正在切换至 F2'
        fi
      else
        [[ "$status_code" != 0 ]] || { printf '账本不兼容/未知仍被回退: %s\n' "$test_case" >&2; exit 1; }
        assert_not_contains "$docker_log" 'compose up '
        assert_not_contains "$docker_log" 'compose build '
        assert_not_contains "$docker_log" 'DROP DATABASE'
        assert_not_contains "$docker_log" 'UPDATE agent_response'
        if [[ "$test_case" == rollback_chat_authority_old_refused ]]; then
          assert_contains "$output_file" '不支持 119 小菱消息权限快照契约'
        elif [[ "$test_case" == rollback_chat_authority_absent_119_aware_refused ]]; then
          assert_contains "$output_file" '数据库尚未具备该结构'
        elif [[ "$test_case" == rollback_chat_authority_partial_refused ]]; then
          assert_contains "$output_file" '迁移结构不完整'
        elif [[ "$test_case" == rollback_chat_authority_revision_mismatch ]]; then
          assert_contains "$output_file" '已记录迁移 119'
        elif [[ "$test_case" == rollback_chat_authority_schema_unknown ]]; then
          assert_contains "$output_file" '无法只读确认小菱权限快照结构'
        elif [[ "$test_case" == rollback_chat_authority_multiple_revisions ]]; then
          assert_contains "$output_file" 'revision 缺失或不唯一'
        elif [[ "$test_case" == rollback_chat_authority_graph_invalid ]]; then
          assert_contains "$output_file" '无法确认数据库是否已经跨过迁移 119'
        elif [[ "$test_case" == rollback_f2_downgrade_refused ]]; then
          assert_contains "$output_file" '当前发布已启用或正在切换至 F2；目标镜像不含同等小菱权限门'
        elif [[ "$test_case" == rollback_f2_current_state_missing_refused ]]; then
          assert_contains "$output_file" '当前发布账本缺失，无法确认已运行版本的权限语义'
        elif [[ "$test_case" == rollback_f2_lock_state_refresh ]]; then
          assert_contains "$output_file" '当前发布已启用或正在切换至 F2'
          assert_contains "$docker_log" 'xiaoling_f2_probe_invoked'
        elif [[ "$test_case" == rollback_f2_activation_marker_symlink_refused ]]; then
          assert_contains "$output_file" 'F2 激活阶段标记无法安全读取'
          assert_not_contains "$docker_log" 'xiaoling_f2_probe_invoked'
        fi
        if [[ "$test_case" == rollback_chat_authority_partial_refused \
          || "$test_case" == rollback_chat_authority_revision_mismatch \
          || "$test_case" == rollback_chat_authority_schema_unknown \
          || "$test_case" == rollback_chat_authority_multiple_revisions \
          || "$test_case" == rollback_chat_authority_graph_invalid ]]; then
          assert_contains "$docker_log" 'compose stop backend'
          assert_contains "$docker_log" 'compose ps --status running --quiet backend'
          [[ -f "$workspace/stopped" ]]
        else
          assert_not_contains "$docker_log" 'compose stop '
        fi
        if [[ "$test_case" == rollback_f2_lock_state_refresh ]]; then
          assert_contains "$workspace/releases/current.env" 'APP_VERSION=4.1.49'
        else
          [[ "$state_before" == "$(file_sha256_or_missing "$workspace/releases/current.env")/$(file_sha256 "$workspace/releases/previous.env")/$(file_sha256 "$workspace/releases/pending.env")" ]] || { echo '拒绝后发布账本被修改' >&2; exit 1; }
        fi
        [[ ! -e "$workspace/maintenance.lock" ]] || { echo '拒绝后维护锁未释放' >&2; exit 1; }
      fi ;;
    *) echo "未知发布测试: $test_case" >&2; exit 1 ;;
  esac
  printf 'release binding case: %s PASS\n' "$test_case"
}

run_release_binding_tests() {
  local workspace="$1/release-binding"
  local test_case failed=0 passed=0
  mkdir -p "$workspace"
      for test_case in stopped_release_binding stopped_release_oneoff write_version legacy_labels legacy_git missing_evidence conflicting_labels wrong_revision invalid_version digest_changed ops_default_drift ops_masked_drift ops_running_drift ops_consistent ops_stopped_container restore_missing_image restore_missing_evidence restore_invalid_heads restore_pinned_image rollback_version rollback_legacy rollback_missing_evidence rollback_internal_flag_no_lock_refused rollback_internal_flag_parent_allowed rollback_ledger_compatible rollback_ledger_empty_old rollback_ledger_written_old rollback_ledger_reference_without_schema rollback_ledger_invalid_json rollback_ledger_probe_failure rollback_ledger_probe_unknown rollback_ledger_db_failure rollback_ledger_schema_unknown rollback_ledger_legacy rollback_member_supported rollback_member_old rollback_member_unknown rollback_member_probe_failure rollback_chat_authority_compatible rollback_chat_authority_old_refused rollback_chat_authority_absent_119_aware_refused rollback_chat_authority_partial_refused rollback_chat_authority_revision_mismatch rollback_chat_authority_schema_unknown rollback_chat_authority_multiple_revisions rollback_chat_authority_graph_invalid rollback_f2_downgrade_refused rollback_f2_capable_allowed rollback_f2_initial_baseline_allowed rollback_f2_activation_pending_refused rollback_f2_activation_marker_symlink_refused rollback_f2_current_state_missing_refused rollback_f2_lock_state_refresh; do
    if bash "$PWD/tests/test_scripts.sh" --release-case "$test_case" "$workspace/$test_case" > "$workspace/$test_case.log" 2>&1; then
      passed=$((passed + 1)); printf 'PASS %s\n' "$test_case"
    else
      failed=$((failed + 1)); printf 'FAIL %s (%s)\n' "$test_case" "$workspace/$test_case.log"
    fi
  done
  printf 'release binding tests: passed=%s failed=%s\n' "$passed" "$failed"
  [[ "$failed" == 0 ]]
}

# 在本机仅执行部署 probe 的标准库隔离 fixture，不 import 应用或调用模型。
run_checkpoint_reader_probe_tests() {
  python3 - "$PWD/lib/checkpoint_compatibility.py" "$PWD/../backend/app" <<'PY'
import ast
import pathlib
import shutil
import subprocess
import sys
import tempfile

probe, app = map(pathlib.Path, sys.argv[1:])
with tempfile.TemporaryDirectory(prefix="prism-reader-probe-") as temporary:
    root = pathlib.Path(temporary)
    (root / "services").mkdir()
    for name in ("agent_responses_service.py", "deepseek_responses_runtime.py"):
        shutil.copyfile(app / "services" / name, root / "services" / name)
    def run(expected, code=0):
        result = subprocess.run([sys.executable, str(probe), str(root)], capture_output=True, text=True, timeout=20)
        assert result.returncode == code, (result.returncode, result.stdout, result.stderr)
        assert result.stdout.strip() == expected, (result.stdout, result.stderr)
    run("supported")
    print("checkpoint reader probe: actual current load PASS")
    source = root / "services" / "agent_responses_service.py"
    original = source.read_text()
    tree = ast.parse(original)
    store = next(item for item in tree.body if isinstance(item, ast.ClassDef) and item.name == "DatabaseCheckpointStore")
    load = next(item for item in store.body if isinstance(item, ast.AsyncFunctionDef) and item.name == "load")
    # 等价于已核对的旧 Store.load 末行，保留全部新 helper 名验证不能靠方法名放行。
    load.body[-1] = ast.parse("return RunCheckpoint.from_dict(value)").body[0]
    source.write_text(ast.unparse(ast.fix_missing_locations(tree)))
    run("unsupported")
    print("checkpoint reader probe: legacy decoder with misleading helper names PASS")
    tree = ast.parse(original)
    store = next(item for item in tree.body if isinstance(item, ast.ClassDef) and item.name == "DatabaseCheckpointStore")
    hydrate = next(item for item in store.body if isinstance(item, ast.FunctionDef) and item.name == "_checkpoint_from_payload")
    for node in ast.walk(hydrate):
        if isinstance(node, ast.If) and ast.unparse(node.test) == "self._transcript_digest(transcript) != expected_digest":
            node.body = [ast.Pass()]
    source.write_text(ast.unparse(ast.fix_missing_locations(tree)))
    run("unsupported")
    print("checkpoint reader probe: reader accepting corrupt digest PASS")
    source.write_text("invalid Python !")
    run("", 2)
    print("checkpoint reader probe: corrupt source fail closed PASS")
    source.unlink()
    run("", 2)
    print("checkpoint reader probe: unavailable source fail closed PASS")
PY
}

# 直接对当前 Backend 源码执行 119 部署能力 probe，再破坏关键契约确认旧/未知镜像被拒绝。
run_chat_authority_probe_tests() {
  python3 - "$PWD/lib/chat_authority_compatibility.py" "$PWD/../backend/app" \
    "$PWD/lib/alembic_revision_compatibility.py" "$PWD/../backend/alembic/versions" <<'PY'
import ast
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile

probe, app, graph_probe, versions = map(pathlib.Path, sys.argv[1:])
with tempfile.TemporaryDirectory(prefix="prism-chat-authority-probe-") as temporary:
    root = pathlib.Path(temporary) / "app"
    for relative in (
        "models/enterprise_chat.py",
        "services/enterprise_chat_service.py",
        "services/enterprise_assistant_runtime_service.py",
        "services/enterprise_assistant_clarification_service.py",
    ):
        target = root / relative
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(app / relative, target)

    env = dict(os.environ, PRISM_APP_ROOT=str(root))

    def run_probe(expected):
        result = subprocess.run([sys.executable, str(probe)], capture_output=True, text=True, env=env, timeout=10)
        assert result.returncode == 0, (result.returncode, result.stdout, result.stderr)
        assert result.stdout.strip() == expected, (result.stdout, result.stderr)

    run_probe("supported")
    print("chat authority probe: current rank writer and both fail-closed readers PASS")

    f2_probe = pathlib.Path(sys.argv[1]).with_name("xiaoling_f2_compatibility.py")

    def run_f2_probe(expected):
        result = subprocess.run([sys.executable, str(f2_probe)], capture_output=True, text=True,
                                env=env, timeout=10)
        assert result.returncode == 0, (result.returncode, result.stdout, result.stderr)
        assert result.stdout.strip() == expected, (result.stdout, result.stderr)

    run_f2_probe("supported")
    print("xiaoling F2 probe: authority and published discussion boundary supported PASS")

    model_file = root / "models/enterprise_chat.py"
    original_model = model_file.read_text(encoding="utf-8")

    class RemoveDiscussionWatermarkColumn(ast.NodeTransformer):
        def __init__(self):
            self.in_message_model = False
            self.changed = False

        def visit_ClassDef(self, node):
            previous = self.in_message_model
            self.in_message_model = node.name == "EnterpriseChatMessage"
            node = self.generic_visit(node)
            self.in_message_model = previous
            return node

        def visit_Assign(self, node):
            if (self.in_message_model and any(isinstance(target, ast.Name)
                    and target.id == "discussion_closed_through_message_id" for target in node.targets)):
                self.changed = True
                return None
            return self.generic_visit(node)

    model_tree = ast.parse(original_model)
    remove_column = RemoveDiscussionWatermarkColumn()
    changed_model = remove_column.visit(model_tree)
    assert remove_column.changed, "discussion watermark ORM column"
    model_file.write_text(ast.unparse(ast.fix_missing_locations(changed_model)), encoding="utf-8")
    run_f2_probe("unsupported")
    print("xiaoling F2 probe: missing publication watermark column refused PASS")
    model_file.write_text(original_model, encoding="utf-8")

    runtime = root / "services/enterprise_assistant_runtime_service.py"
    original = runtime.read_text(encoding="utf-8")

    class RemoveDiscussionWatermark(ast.NodeTransformer):
        def __init__(self):
            self.changed = False

        def visit_Assign(self, node):
            if any(isinstance(target, ast.Attribute)
                   and target.attr == "discussion_closed_through_message_id" for target in node.targets):
                self.changed = True
                node.value = ast.Constant(value=0)
                return node
            return self.generic_visit(node)

    tree = ast.parse(original)
    remove_watermark = RemoveDiscussionWatermark()
    changed_tree = remove_watermark.visit(tree)
    assert remove_watermark.changed, "published discussion watermark assignment"
    runtime.write_text(ast.unparse(ast.fix_missing_locations(changed_tree)), encoding="utf-8")
    run_f2_probe("unsupported")
    print("xiaoling F2 probe: missing publication watermark refused PASS")
    runtime.write_text(original, encoding="utf-8")

    finalizer_without_clearance = original.replace(
        "_require_model_send_clearance(db, run=run, state=state, checkpoint=checkpoint)",
        "pass",
        1,
    )
    assert finalizer_without_clearance != original
    runtime.write_text(finalizer_without_clearance, encoding="utf-8")
    run_f2_probe("unsupported")
    print("xiaoling F2 probe: finalizer missing model-send gate refused PASS")

    class HideFinalizerClearance(ast.NodeTransformer):
        def __init__(self):
            self.in_target = False
            self.hidden = False

        def visit_FunctionDef(self, node):
            previous = self.in_target
            self.in_target = node.name == "_finalize_runtime"
            node = self.generic_visit(node)
            self.in_target = previous
            return node

        def visit_Expr(self, node):
            if (self.in_target and isinstance(node.value, ast.Call)
                    and isinstance(node.value.func, ast.Name)
                    and node.value.func.id == "_require_model_send_clearance"):
                self.hidden = True
                return ast.If(test=ast.Constant(value=False), body=[node], orelse=[])
            return node

    tree = ast.parse(original)
    hider = HideFinalizerClearance()
    changed_tree = hider.visit(tree)
    assert hider.hidden, "finalizer clearance call"
    runtime.write_text(ast.unparse(ast.fix_missing_locations(changed_tree)), encoding="utf-8")
    run_f2_probe("unsupported")
    print("xiaoling F2 probe: unreachable finalizer model-send gate refused PASS")
    runtime.write_text(original, encoding="utf-8")

    class EmptySupersededHandler(ast.NodeTransformer):
        def __init__(self):
            self.in_target = False
            self.changed = False

        def visit_FunctionDef(self, node):
            previous = self.in_target
            self.in_target = node.name == "_finalize_runtime"
            node = self.generic_visit(node)
            self.in_target = previous
            return node

        def visit_ExceptHandler(self, node):
            if (self.in_target and node.type is not None
                    and "SupersededByAuthorityDirectiveError" in ast.unparse(node.type)):
                self.changed = True
                node.body = [ast.Pass()]
                return node
            return self.generic_visit(node)

    tree = ast.parse(original)
    empty_handler = EmptySupersededHandler()
    changed_tree = empty_handler.visit(tree)
    assert empty_handler.changed, "finalizer superseded exception handler"
    runtime.write_text(ast.unparse(ast.fix_missing_locations(changed_tree)), encoding="utf-8")
    run_f2_probe("unsupported")
    print("xiaoling F2 probe: finalizer that swallows authority rejection refused PASS")
    runtime.write_text(original, encoding="utf-8")

    class ResetWithheldAfterTrue(ast.NodeTransformer):
        def __init__(self):
            self.in_target = False
            self.changed = False

        def visit_FunctionDef(self, node):
            previous = self.in_target
            self.in_target = node.name == "_finalize_runtime"
            node = self.generic_visit(node)
            self.in_target = previous
            return node

        def visit_ExceptHandler(self, node):
            if (self.in_target and node.type is not None
                    and "SupersededByAuthorityDirectiveError" in ast.unparse(node.type)):
                node.body.append(ast.Assign(
                    targets=[ast.Name(id="withheld", ctx=ast.Store())], value=ast.Constant(value=False),
                ))
                self.changed = True
                return node
            return self.generic_visit(node)

    tree = ast.parse(original)
    reset_withheld = ResetWithheldAfterTrue()
    changed_tree = reset_withheld.visit(tree)
    assert reset_withheld.changed, "finalizer withheld reset mutation"
    runtime.write_text(ast.unparse(ast.fix_missing_locations(changed_tree)), encoding="utf-8")
    run_f2_probe("unsupported")
    print("xiaoling F2 probe: finalizer cannot reset withheld after authority rejection PASS")
    runtime.write_text(original, encoding="utf-8")

    class PublishBeforeFinalizerClearance(ast.NodeTransformer):
        def __init__(self):
            self.in_target = False
            self.changed = False

        def visit_FunctionDef(self, node):
            previous = self.in_target
            self.in_target = node.name == "_finalize_runtime"
            node = self.generic_visit(node)
            self.in_target = previous
            return node

        def visit_Try(self, node):
            node = self.generic_visit(node)
            if not self.in_target:
                return node
            gate_index = next((index for index, statement in enumerate(node.body)
                               if isinstance(statement, ast.Expr) and isinstance(statement.value, ast.Call)
                               and isinstance(statement.value.func, ast.Name)
                               and statement.value.func.id == "_require_model_send_clearance"), None)
            if gate_index is not None:
                node.body.insert(gate_index, ast.Assign(
                    targets=[ast.Attribute(value=ast.Name(id="run", ctx=ast.Load()),
                                           attr="response_text", ctx=ast.Store())],
                    value=ast.Constant(value="unsafe pre-gate publication"),
                ))
                self.changed = True
            return node

    tree = ast.parse(original)
    publish_before_gate = PublishBeforeFinalizerClearance()
    changed_tree = publish_before_gate.visit(tree)
    assert publish_before_gate.changed, "finalizer pre-gate publication mutation"
    runtime.write_text(ast.unparse(ast.fix_missing_locations(changed_tree)), encoding="utf-8")
    run_f2_probe("unsupported")
    print("xiaoling F2 probe: finalizer clearance after response write refused PASS")
    runtime.write_text(original, encoding="utf-8")

    tree = ast.parse(original)
    tree.body = [node for node in tree.body if not (
        isinstance(node, ast.FunctionDef) and node.name == "_authority_candidate_messages"
    )]
    runtime.write_text(ast.unparse(ast.fix_missing_locations(tree)), encoding="utf-8")
    run_f2_probe("unsupported")
    print("xiaoling F2 probe: legacy runtime without current-discussion candidates refused PASS")
    runtime.write_text(original, encoding="utf-8")

    for call, description in (
        ("_require_model_send_clearance(db, run=run, state=current, checkpoint=saved_checkpoint)",
         "billing send gate"),
        ("_live_role_snapshot(current_db, state)", "tool live-role gate"),
    ):
        changed = original.replace(call, "pass", 1)
        assert changed != original, call
        runtime.write_text(changed, encoding="utf-8")
        run_f2_probe("unsupported")
        print(f"xiaoling F2 probe: missing {description} refused PASS")
    runtime.write_text(original, encoding="utf-8")

    class RemoveGuard(ast.NodeTransformer):
        def __init__(self, function_name, marker):
            self.function_name = function_name
            self.marker = marker
            self.in_target = False
            self.removed = False

        def visit_FunctionDef(self, node):
            previous = self.in_target
            self.in_target = node.name == self.function_name
            node = self.generic_visit(node)
            self.in_target = previous
            return node

        def visit_If(self, node):
            node = self.generic_visit(node)
            if self.in_target and self.marker in ast.unparse(node.test):
                self.removed = True
                return None
            return node

    for function_name, marker, description in (
        ("_authority_candidate_messages", "_MAX_AUTHORITY_CANDIDATES", "candidate overflow guard"),
        ("_render_runtime_context", "_MAX_CONTEXT_CHARS", "permission-context budget guard"),
    ):
        tree = ast.parse(original)
        remover = RemoveGuard(function_name, marker)
        changed_tree = remover.visit(tree)
        assert remover.removed, (function_name, marker)
        runtime.write_text(ast.unparse(ast.fix_missing_locations(changed_tree)), encoding="utf-8")
        run_f2_probe("unsupported")
        print(f"xiaoling F2 probe: missing {description} refused PASS")
    runtime.write_text(original, encoding="utf-8")

    class RemoveRecentBudgetLoop(ast.NodeTransformer):
        def __init__(self):
            self.in_target = False
            self.removed = False

        def visit_FunctionDef(self, node):
            previous = self.in_target
            self.in_target = node.name == "_render_runtime_context"
            node = self.generic_visit(node)
            self.in_target = previous
            return node

        def visit_For(self, node):
            if self.in_target and "reversed(rendered)" in ast.unparse(node.iter):
                self.removed = True
                return None
            return self.generic_visit(node)

    tree = ast.parse(original)
    remover = RemoveRecentBudgetLoop()
    changed_tree = remover.visit(tree)
    assert remover.removed, "recent context budget loop"
    runtime.write_text(ast.unparse(ast.fix_missing_locations(changed_tree)), encoding="utf-8")
    run_f2_probe("unsupported")
    print("xiaoling F2 probe: missing recent-context budget loop refused PASS")
    runtime.write_text(original, encoding="utf-8")

    tree = ast.parse(original)
    render_context = next(node for node in tree.body
                          if isinstance(node, ast.FunctionDef) and node.name == "_render_runtime_context")
    recent_loop = next(node for node in render_context.body
                       if isinstance(node, ast.For) and ast.unparse(node.iter) == "reversed(rendered)")
    budget_guard_index = next(index for index, node in enumerate(recent_loop.body)
                              if isinstance(node, ast.If) and ast.unparse(node.test) == "cost > budget")
    append_index = next(index for index, node in enumerate(recent_loop.body)
                        if isinstance(node, ast.Expr) and isinstance(node.value, ast.Call)
                        and isinstance(node.value.func, ast.Attribute) and node.value.func.attr == "append")
    append_statement = recent_loop.body.pop(append_index)
    if append_index < budget_guard_index:
        budget_guard_index -= 1
    recent_loop.body.insert(budget_guard_index, append_statement)
    runtime.write_text(ast.unparse(ast.fix_missing_locations(tree)), encoding="utf-8")
    run_f2_probe("unsupported")
    print("xiaoling F2 probe: recent context append before budget guard refused PASS")
    runtime.write_text(original, encoding="utf-8")

    class HideBudgetControl(ast.NodeTransformer):
        def __init__(self, mode):
            self.mode = mode
            self.in_target = False
            self.hidden = False

        def visit_FunctionDef(self, node):
            previous = self.in_target
            self.in_target = node.name == "_render_runtime_context"
            node = self.generic_visit(node)
            self.in_target = previous
            return node

        def visit_If(self, node):
            node = self.generic_visit(node)
            if (self.in_target and self.mode == "guard"
                    and "_MAX_CONTEXT_CHARS" in ast.unparse(node.test)):
                self.hidden = True
                return ast.If(test=ast.Constant(value=False), body=[node], orelse=[])
            return node

        def visit_For(self, node):
            if (self.in_target and self.mode == "loop"
                    and "reversed(rendered)" in ast.unparse(node.iter)):
                self.hidden = True
                return ast.If(test=ast.Constant(value=False), body=[node], orelse=[])
            return self.generic_visit(node)

    for mode, description in (
        ("guard", "unreachable permission-context budget guard"),
        ("loop", "unreachable recent-context budget loop"),
    ):
        tree = ast.parse(original)
        hider = HideBudgetControl(mode)
        changed_tree = hider.visit(tree)
        assert hider.hidden, description
        runtime.write_text(ast.unparse(ast.fix_missing_locations(changed_tree)), encoding="utf-8")
        run_f2_probe("unsupported")
        print(f"xiaoling F2 probe: {description} refused PASS")
    runtime.write_text(original, encoding="utf-8")

    chat = root / "services/enterprise_chat_service.py"
    original = chat.read_text(encoding="utf-8")
    tree = ast.parse(original)
    send = next(node for node in tree.body if isinstance(node, ast.FunctionDef) and node.name == "send_message")
    message_call = next(node for node in ast.walk(send)
                        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
                        and node.func.id == "EnterpriseChatMessage")
    message_call.keywords = [item for item in message_call.keywords if item.arg != "sender_authority_rank"]
    chat.write_text(ast.unparse(ast.fix_missing_locations(tree)), encoding="utf-8")
    run_probe("unsupported")
    print("chat authority probe: old writer with no send-time rank refused PASS")
    chat.write_text(original, encoding="utf-8")

    runtime = root / "services/enterprise_assistant_runtime_service.py"
    original = runtime.read_text(encoding="utf-8")
    guard_start = original.index("def _assert_no_newer_authority_directive(")
    guard_end = original.index("\ndef ", guard_start + 1)
    guard = original[guard_start:guard_end]
    legacy_directive_guard = 'message.sender_authority_rank is None and "@小菱" in (message.content or "")'
    assert legacy_directive_guard in guard
    runtime.write_text(
        original[:guard_start] + guard.replace(legacy_directive_guard, "False", 1) + original[guard_end:],
        encoding="utf-8",
    )
    run_probe("unsupported")
    print("chat authority probe: runtime that revives unknown legacy authority refused PASS")
    runtime.write_text(
        original[:guard_start] + guard.replace(legacy_directive_guard,
            legacy_directive_guard.replace(" is None", " is not None"), 1) + original[guard_end:],
        encoding="utf-8",
    )
    run_probe("unsupported")
    print("chat authority probe: inverted unknown-rank guard refused PASS")
    runtime.write_text(original.replace("int(message.sender_authority_rank)", "0", 1), encoding="utf-8")
    run_probe("unsupported")
    print("chat authority probe: disabled legacy-rank branch refused PASS")
    runtime.write_text(original, encoding="utf-8")

    tree = ast.parse(original)
    live_snapshot = next(node for node in tree.body
                         if isinstance(node, ast.FunctionDef) and node.name == "_live_role_snapshot")
    live_snapshot.body = [
        statement for statement in live_snapshot.body
        if not (isinstance(statement, ast.Expr) and isinstance(statement.value, ast.Call)
                and isinstance(statement.value.func, ast.Name)
                and statement.value.func.id == "_assert_no_newer_authority_directive")
    ]
    runtime.write_text(ast.unparse(ast.fix_missing_locations(tree)), encoding="utf-8")
    run_probe("unsupported")
    print("chat authority probe: runtime missing the send gate call site refused PASS")
    runtime.write_text(original, encoding="utf-8")

    tree = ast.parse(original)
    guard = next(node for node in tree.body
                 if isinstance(node, ast.FunctionDef) and node.name == "_assert_no_newer_authority_directive")
    check = next((node for node in guard.body if isinstance(node, ast.FunctionDef) and node.name == "check"), guard)
    blocking_branch = next(node for node in check.body
                           if isinstance(node, ast.If) and isinstance(node.test, ast.Name)
                           and node.test.id == "superseded")
    blocking_branch.body = [ast.Pass()]
    runtime.write_text(ast.unparse(ast.fix_missing_locations(tree)), encoding="utf-8")
    run_probe("unsupported")
    print("chat authority probe: runtime without a blocking raise refused PASS")
    runtime.write_text(original, encoding="utf-8")

    for mode in ("current", "fresh", "unlocked", "unlocked-members", "early-return", "always-false"):
        tree = ast.parse(original)
        guard = next(node for node in tree.body
                     if isinstance(node, ast.FunctionDef) and node.name == "_assert_no_newer_authority_directive")
        check = next(node for node in guard.body if isinstance(node, ast.FunctionDef) and node.name == "check")
        branch = next(node for node in guard.body if isinstance(node, ast.If)
                      and isinstance(node.test, ast.Name) and node.test.id == "current_authority_read")
        if mode == "current":
            branch.body = [ast.Pass()]
        elif mode == "fresh":
            branch.orelse = [ast.Pass()]
        elif mode == "unlocked":
            read = next(node for node in ast.walk(check) if isinstance(node, ast.Call)
                        and isinstance(node.func, ast.Name) and node.func.id == "_newer_human_messages")
            for keyword in read.keywords:
                if keyword.arg == "lock":
                    keyword.value = ast.Constant(value=False)
        elif mode == "unlocked-members":
            read = next(node for node in ast.walk(check) if isinstance(node, ast.Call)
                        and isinstance(node.func, ast.Name) and node.func.id == "_role_snapshot")
            for keyword in read.keywords:
                if keyword.arg == "lock_current":
                    keyword.value = ast.Constant(value=False)
        elif mode == "early-return":
            guard.body.insert(0, ast.Return(value=None))
        else:
            assignment = next(node for node in check.body if isinstance(node, ast.Assign)
                              and any(isinstance(target, ast.Name) and target.id == "superseded"
                                      for target in node.targets))
            assignment.value = ast.BoolOp(op=ast.And(), values=[ast.Constant(value=False), assignment.value])
        runtime.write_text(ast.unparse(ast.fix_missing_locations(tree)), encoding="utf-8")
        run_probe("unsupported")
        print(f"chat authority probe: weakened {mode} authority read refused PASS")
    runtime.write_text(original, encoding="utf-8")

    result = subprocess.run([sys.executable, str(graph_probe), str(versions),
                             "119_chat_message_authority", "118_clarification_authority"],
                            capture_output=True, text=True, timeout=10)
    assert result.returncode == 0 and result.stdout.strip() == "compatible", (result.stdout, result.stderr)
    result = subprocess.run([sys.executable, str(graph_probe), str(versions),
                             "119_chat_message_authority", "119_chat_message_authority"],
                            capture_output=True, text=True, timeout=10)
    assert result.returncode == 0 and result.stdout.strip() == "compatible", (result.stdout, result.stderr)
    result = subprocess.run([sys.executable, str(graph_probe), str(versions),
                             "119_chat_message_authority", "120_not_in_target_chain"],
                            capture_output=True, text=True, timeout=10)
    assert result.returncode == 0 and result.stdout.strip() == "incompatible", (result.stdout, result.stderr)
    print("chat authority rollout: pre-119 ancestor, current 119, and unknown future revision classified PASS")

    with tempfile.TemporaryDirectory(prefix="prism-broken-alembic-graph-") as temporary:
        broken_versions = pathlib.Path(temporary) / "versions"
        shutil.copytree(versions, broken_versions)
        (broken_versions / "broken_graph_fixture.py").write_text("revision = (\n", encoding="utf-8")
        result = subprocess.run([sys.executable, str(graph_probe), str(broken_versions),
                                 "119_chat_message_authority", "118_clarification_authority"],
                                capture_output=True, text=True, timeout=10)
        assert result.returncode != 0, (result.stdout, result.stderr)
        print("chat authority rollout: broken migration graph returns probe failure PASS")
PY
}

# 迁移 119 的部署状态判定必须匹配迁移定义中的完整 SQL 控制流，不能只命中关键词。
run_chat_authority_schema_compatibility_tests() {
  python3 tests/test_chat_authority_schema_compatibility.py
}

# 写入可预测的 Docker 命令替身。
# 参数: $1 目标可执行文件路径。
# 返回: 写入和 chmod 成功时返回 0。
write_fake_docker() {
  local target="$1"
  cat > "$target" <<'SCRIPT'
#!/usr/bin/env bash
set -eu
log_file="${FAKE_DOCKER_LOG:?FAKE_DOCKER_LOG is required}"
printf '%s\n' "$*" >> "$log_file"

case "${1:-}" in
  compose)
    shift
    case "${1:-}" in
      version)
        printf '%s\n' 'Docker Compose version v2.test'
        ;;
      --env-file)
        env_file="${2:?env file is required}"
        shift 2
        if [[ "${1:-}" == "config" && "${2:-}" == "--environment" ]]; then
          awk '/^[[:space:]]*(MYSQL_ROOT_PASSWORD|MYSQL_PASSWORD|MYSQL_DATABASE|DEEPSEEK_API_KEY)[[:space:]]*=/ {
            line=$0
            sub(/^[[:space:]]*/, "", line)
            sub(/[[:space:]]+#.*/, "", line)
            gsub(/\$\{PRISM_TEST_CREDENTIAL_PADDING_NOT_SET:-\}/, "", line)
            print line
          }' "$env_file"
        fi
        ;;
      ps)
        [[ "${2:-}" == "-q" ]] && printf 'cid-%s\n' "${3:-unknown}"
        ;;
      exec)
        if [[ "${FAKE_DOCKER_SCENARIO:-}" == "verify_missing_024" ]]; then
          case "$*" in
            *'table_name='*'project_source_archive'*) printf '%s\n' '0' ;;
            *'SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='*)
              printf '%s\n' '25'
              ;;
            *'SELECT version_num FROM alembic_version'*) printf '%s\n' '024' ;;
            *'CREATE DATABASE'*|*'DROP DATABASE'*) ;;
            *) cat >/dev/null ;;
          esac
        elif [[ "${FAKE_DOCKER_SCENARIO:-}" == "backup_archive_drift" ]]; then
          case "$*" in
            *'project_source_archive'*)
              state_file="${FAKE_BACKUP_STATE:?FAKE_BACKUP_STATE is required}"
              stats_count=0
              [[ ! -f "$state_file" ]] || read -r stats_count < "$state_file"
              stats_count=$((stats_count + 1))
              printf '%s\n' "$stats_count" > "$state_file"
              if [[ "$stats_count" == "1" ]]; then
                printf '1\t100\t100\n'
              else
                printf '1\t101\t101\n'
              fi
              ;;
            *'mysqldump'*)
              printf 'mysqldump must not run inside the MySQL daemon container\n' >&2
              exit 92
              ;;
          esac
        else
          case "$*" in
            *"backend alembic heads"*) printf '%s\n' '009 (head)' ;;
            *" mysql "*) printf '%s\n' '009' ;;
          esac
        fi
        ;;
    esac
    ;;
  inspect)
    last=""
    for last in "$@"; do :; done
    case "$*" in
      *'{{.Id}}'*)
        case "$last" in
          cr_mysql) printf '%s\n' 'cid-mysql' ;;
          cr_testdb) printf '%s\n' 'cid-cr_testdb' ;;
          *) printf 'cid-%s\n' "$last" ;;
        esac
        ;;
      *'{{.Image}}'*)
        case "$last" in
          cid-mysql) printf 'sha256:%064d\n' 0 | tr '0' 'a' ;;
          cr_backend) printf '%s\n' 'sha256:running-backend' ;;
          cr_frontend) printf '%s\n' 'sha256:running-frontend' ;;
          *) printf '%s\n' 'unknown' ;;
        esac
        ;;
      *'{{.State.Running}}'*) printf '%s\n' 'true' ;;
      *'{{.HostConfig.Memory}}'*) printf '%s\n' '0' ;;
      *)
        case "$last" in
          cid-*) printf '%s\n' 'healthy' ;;
          cr_backend) printf '%s\n' 'sha256:running-backend' ;;
          cr_frontend) printf '%s\n' 'sha256:running-frontend' ;;
          *) printf '%s\n' 'unknown' ;;
        esac
        ;;
    esac
    ;;
  run)
    case "$*" in
      *'mysqldump'*)
        env_file=""
        previous=""
        for argument in "$@"; do
          if [[ "$previous" == "--env-file" ]]; then env_file="$argument"; fi
          previous="$argument"
        done
        [[ -n "$env_file" && -f "$env_file" ]] || {
          printf 'one-off mysqldump client is missing its env file\n' >&2
          exit 93
        }
        env_mode="$(stat -c '%a' "$env_file" 2>/dev/null || stat -f '%Lp' "$env_file")"
        [[ "$env_mode" == "600" ]] || {
          printf 'one-off mysqldump env file permissions are not 0600\n' >&2
          exit 95
        }
        if [[ -n "${FAKE_BACKUP_ENV_KEYS:-}" ]]; then
          awk -F= '{ print $1 }' "$env_file" > "$FAKE_BACKUP_ENV_KEYS"
        fi
        if [[ "${FAKE_BACKUP_CLIENT_FAIL:-0}" == "1" ]]; then
          printf 'simulated mysqldump client failure\n' >&2
          exit 91
        fi
        printf '%s\n' 'CREATE TABLE backup_test(id INT);'
        ;;
      *) printf 'unexpected docker run in script tests: %s\n' "$*" >&2; exit 94 ;;
    esac
    ;;
  exec)
    if [[ "${FAKE_DOCKER_SCENARIO:-}" == "verify_missing_024" ]]; then
      case "$*" in
        *'table_name='*'project_source_archive'*) printf '%s\n' '0' ;;
        *'SELECT COUNT(*) FROM information_schema.tables WHERE table_schema='*)
          printf '%s\n' '25'
          ;;
        *'SELECT version_num FROM alembic_version'*) printf '%s\n' '024' ;;
        *'SELECT 1'*) printf '%s\n' '1' ;;
        *'CREATE DATABASE'*|*'DROP DATABASE'*) ;;
        *) cat >/dev/null ;;
      esac
    else
      cat >/dev/null
    fi
    ;;
  image)
    case "${2:-}" in
      ls)
        case "${3:-}" in
          prism-backend)
            printf '%s\n' be-current be-previous be-running be-new be-old
            ;;
          prism-frontend)
            printf '%s\n' fe-current fe-previous fe-running fe-new fe-old
            ;;
        esac
        ;;
      inspect)
        last=""
        for last in "$@"; do :; done
        if [[ "${FAKE_DOCKER_SCENARIO:-}" == "playwright_stateful" ]]; then
          state_file="${FAKE_PLAYWRIGHT_STATE_FILE:?FAKE_PLAYWRIGHT_STATE_FILE is required}"
          case "$last" in
            *@sha256:*) digest="${last##*@}" ;;
            prism-sandbox-playwright:protected-*)
              digest="$(awk -v tag="$last" '$1 == "tag" && $2 == tag { print $3; exit }' "$state_file")"
              ;;
            *) digest="" ;;
          esac
          [[ -n "$digest" ]] && grep -Fqx -- "image $digest" "$state_file" || exit 1
          printf '%s\n' "$digest"
          exit 0
        fi
        if [[ "${FAKE_DOCKER_SCENARIO:-}" == "missing_playwright" \
          && "$last" == *"sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc" ]]; then
          exit 1
        fi
        case "$last" in
          prism-backend:be-running) printf '%s\n' 'sha256:running-backend' ;;
          prism-frontend:fe-running) printf '%s\n' 'sha256:running-frontend' ;;
          prism-sandbox-python:*) printf '%s\n' '{"Id":"sha256:1111111111111111111111111111111111111111111111111111111111111111"}' ;;
          prism-sandbox-node:*) printf '%s\n' '{"Id":"sha256:2222222222222222222222222222222222222222222222222222222222222222"}' ;;
          prism-sandbox-java:*) printf '%s\n' '{"Id":"sha256:3333333333333333333333333333333333333333333333333333333333333333"}' ;;
          prism-sandbox-go:*) printf '%s\n' '{"Id":"sha256:4444444444444444444444444444444444444444444444444444444444444444"}' ;;
          prism-sandbox-php:*) printf '%s\n' '{"Id":"sha256:5555555555555555555555555555555555555555555555555555555555555555"}' ;;
          *) printf 'sha256:%s\n' "$(printf '%s' "$last" | tr ':/' '--')" ;;
        esac
        ;;
      tag)
        if [[ "${FAKE_DOCKER_SCENARIO:-}" == "playwright_stateful" ]]; then
          state_file="${FAKE_PLAYWRIGHT_STATE_FILE:?FAKE_PLAYWRIGHT_STATE_FILE is required}"
          source_ref="${3:?source image is required}"
          target_tag="${4:?target tag is required}"
          digest="${source_ref##*@}"
          grep -Fqx -- "image $digest" "$state_file" || exit 1
          awk -v tag="$target_tag" '!($1 == "tag" && $2 == tag)' "$state_file" > "$state_file.tmp"
          printf 'tag %s %s\n' "$target_tag" "$digest" >> "$state_file.tmp"
          mv "$state_file.tmp" "$state_file"
        fi
        ;;
      prune)
        if [[ "${FAKE_DOCKER_SCENARIO:-}" == "playwright_stateful" ]]; then
          state_file="${FAKE_PLAYWRIGHT_STATE_FILE:?FAKE_PLAYWRIGHT_STATE_FILE is required}"
          awk '
            $1 == "tag" { tags[$3]=1; lines[NR]=$0; next }
            $1 == "image" { images[NR]=$2; next }
            { lines[NR]=$0 }
            END {
              for (i=1; i<=NR; i++) {
                if (i in images) { if (images[i] in tags) print "image " images[i] }
                else if (i in lines) print lines[i]
              }
            }
          ' "$state_file" > "$state_file.tmp"
          mv "$state_file.tmp" "$state_file"
        fi
        ;;
      rm)
        ;;
    esac
    ;;
  builder)
    ;;
esac
SCRIPT
  chmod +x "$target"
}

# 写入恢复失败模拟专用的 Docker 命令替身。
# 参数: $1 目标可执行文件路径。
# 返回: 写入和 chmod 成功时返回 0。
write_restore_fake_docker() {
  write_release_fake_docker "$1"
}

# 写入可预测的 curl 命令替身。
# 参数: $1 目标可执行文件路径。
# 返回: 写入和 chmod 成功时返回 0。
write_fake_curl() {
  local target="$1"
  cat > "$target" <<'SCRIPT'
#!/usr/bin/env bash
set -eu
case " $* " in
  *"/healthz"*) printf '%s' '{"status":"ok","release":"test"}' ;;
  *" http://"*) printf '%s' '308' ;;
  *) ;;
esac
SCRIPT
  chmod +x "$target"
}

# 写入可预测的 df 命令替身，覆盖资源告警与临界分支。
# 参数: $1 目标可执行文件路径。
# 返回: 写入和 chmod 成功时返回 0。
write_fake_df() {
  local target="$1"
  cat > "$target" <<'SCRIPT'
#!/usr/bin/env bash
set -eu
percent="${FAKE_DF_PERCENT:-50}"
[[ "${FAKE_DF_FAIL:-0}" != 1 ]] || exit 23
available="${FAKE_DF_AVAILABLE_KIB:-50000000}"
printf '%s\n' 'Filesystem 1024-blocks Used Available Capacity Mounted on'
printf '/dev/test 100000000 50000000 %s %s%% /\n' "$available" "$percent"
SCRIPT
  chmod +x "$target"
}

# 用隔离的 df/Docker 替身验证发布容量门禁边界；不连接生产。
run_deploy_capacity_validation() {
  local workspace="$1/capacity-gate"
  local fake_bin="$workspace/bin"
  local output_file="$workspace/output.log"
  mkdir -p "$fake_bin" "$workspace/repo" "$workspace/backups"
  write_release_fake_docker "$fake_bin/docker"
  write_fake_df "$fake_bin/df"
  : > "$workspace/docker.log"

  env PATH="$fake_bin:$PATH" FAKE_RELEASE_WORKSPACE="$workspace" \
    FAKE_DOCKER_LOG="$workspace/docker.log" FAKE_DF_PERCENT=88 \
    FAKE_DF_AVAILABLE_KIB=24000000 OPS_DISK_MAX_PERCENT=85 \
    OPS_DISK_CRITICAL_PERCENT=95 \
    bash -c 'source ./lib/common.sh; assert_deploy_capacity "$1" "$2"' _ \
    "$workspace/repo" "$workspace/backups" > "$output_file" 2>&1
  assert_contains "$output_file" '发布容量检查通过(docker:'

  if env PATH="$fake_bin:$PATH" FAKE_RELEASE_WORKSPACE="$workspace" \
    FAKE_DOCKER_LOG="$workspace/docker.log" FAKE_DF_PERCENT=95 \
    FAKE_DF_AVAILABLE_KIB=24000000 OPS_DISK_MAX_PERCENT=85 \
    OPS_DISK_CRITICAL_PERCENT=95 \
    bash -c 'source ./lib/common.sh; assert_deploy_capacity "$1" "$2"' _ \
    "$workspace/repo" "$workspace/backups" > "$output_file" 2>&1; then
    printf '发布容量门禁未拒绝 95%% 临界使用率\n' >&2
    exit 1
  fi
  assert_contains "$output_file" '文件系统容量不足'

  if env PATH="$fake_bin:$PATH" FAKE_RELEASE_WORKSPACE="$workspace" \
    FAKE_DOCKER_LOG="$workspace/docker.log" FAKE_DF_PERCENT=88 \
    FAKE_DF_AVAILABLE_KIB=8000000 OPS_DISK_MAX_PERCENT=85 \
    OPS_DISK_CRITICAL_PERCENT=95 \
    bash -c 'source ./lib/common.sh; assert_deploy_capacity "$1" "$2"' _ \
    "$workspace/repo" "$workspace/backups" > "$output_file" 2>&1; then
    printf '发布容量门禁未拒绝低于 12 GiB 的可用空间\n' >&2
    exit 1
  fi
  assert_contains "$output_file" '文件系统容量不足'

  if env PATH="$fake_bin:$PATH" FAKE_RELEASE_WORKSPACE="$workspace" \
    FAKE_DOCKER_LOG="$workspace/docker.log" FAKE_DF_FAIL=1 \
    bash -c 'source ./lib/common.sh; assert_deploy_capacity "$1" "$2"' _ \
    "$workspace/repo" "$workspace/backups" > "$output_file" 2>&1; then
    printf '发布容量门禁未拒绝无法采集的容量\n' >&2
    exit 1
  fi
  assert_contains "$output_file" '无法读取 repository 文件系统容量'

  if env PATH="$fake_bin:$PATH" FAKE_RELEASE_WORKSPACE="$workspace/missing" \
    FAKE_DOCKER_LOG="$workspace/docker.log" \
    bash -c 'source ./lib/common.sh; assert_deploy_capacity "$1" "$2"' _ \
    "$workspace/repo" "$workspace/backups" > "$output_file" 2>&1; then
    printf '发布容量门禁未拒绝不可访问的 Docker 数据目录\n' >&2
    exit 1
  fi
  assert_contains "$output_file" 'Docker 数据目录不可访问'
  printf 'deploy capacity gate: PASS\n'
}

# 执行 ops-check 的全绿和参数错误模拟。
# 参数: $1 fake bin 目录；$2 测试根目录。
# 返回: 所有断言通过时返回 0。
run_ops_check_simulation() {
  local fake_bin="$2/ops-bin"
  local workspace="$2"
  local backup_dir="$workspace/backups"
  local persistent_backup_dir="$workspace/persistent-backups"
  local env_file="$workspace/ops.env"
  local backup_file="$persistent_backup_dir/code_review_20990101_000000.sql.gz"
  local stale_lexical_backup="$persistent_backup_dir/code_review_pre018_20990101.sql.gz"
  local output_file="$workspace/ops.json"
  local error_file="$workspace/ops-error.json"
  local degraded_file="$workspace/ops-degraded.json"
  local exit_code

  local RELEASE_STATE_DIR="$workspace/ops-release-state"
  local FAKE_RELEASE_WORKSPACE="$workspace"
  export RELEASE_STATE_DIR FAKE_RELEASE_WORKSPACE
  mkdir -p "$persistent_backup_dir" "$fake_bin" "$RELEASE_STATE_DIR"
  write_release_fake_docker "$fake_bin/docker"
  write_fake_curl "$fake_bin/curl"
  write_fake_df "$fake_bin/df"
  ln -s "$persistent_backup_dir" "$backup_dir"
  cat > "$env_file" <<'ENV'
APP_DOMAIN=example.test
MYSQL_ROOT_PASSWORD=RootCredentialForTests2026Alpha01
MYSQL_PASSWORD=AppCredentialForTests2026Beta002
APP_RELEASE=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
APP_VERSION=3.8.2
BACKEND_RELEASE=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
FRONTEND_RELEASE=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
ENV
  printf 'BACKUP_DIR=%s\n' "$persistent_backup_dir" >> "$env_file"
  cat > "$RELEASE_STATE_DIR/current.env" <<'STATE'
RELEASE_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
APP_VERSION=3.8.2
BACKEND_RELEASE=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
FRONTEND_RELEASE=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
STATE
  printf '%s\n' 'CREATE TABLE healthcheck(id INT);' | gzip -c > "$backup_file"
  printf '%s\n' 'stale backup without checksum' | gzip -c > "$stale_lexical_backup"
  touch -t 202001010000 "$stale_lexical_backup"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$backup_file" > "$backup_file.sha256"
  else
    shasum -a 256 "$backup_file" > "$backup_file.sha256"
  fi

  : > "$workspace/docker-ops.log"
  env -u BACKUP_DIR \
    PATH="$fake_bin:$PATH" \
    FAKE_DOCKER_LOG="$workspace/docker-ops.log" \
    FAKE_DF_PERCENT=50 \
    DEPLOY_ENV_FILE="$env_file" \
    BACKUP_MAX_AGE_HOURS=48 \
    OPS_DISK_MAX_PERCENT=100 \
    OPS_MEMORY_MAX_PERCENT=100 \
    OPS_HTTPS_REQUIRED=TRUE \
    ./ops-check.sh > "$output_file"

  python3 - "$output_file" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    payload = json.load(source)
assert payload["schema_version"] == 1
assert payload["status"] == "ok"
expected = {"release", "containers", "disk", "memory", "backup", "alembic", "https"}
# 定时任务检查：测试环境没有 systemctl 时必须如实报告 unknown/not_installed，且不能把巡检拉成降级。
scheduled = {"maintenance", "restore_verification"}
assert set(payload["checks"]) == expected | scheduled
assert all(payload["checks"][name]["ok"] is True for name in expected | scheduled)
for name in scheduled:
    assert payload["checks"][name]["status"] == "ok"
    assert payload["checks"][name]["job_state"] in {"unknown", "not_installed", "never_run", "ok", "running"}
assert payload["checks"]["containers"]["services"]["redis"] in {"healthy", "running"}
assert payload["checks"]["https"]["http_redirect_code"] == "308"
assert payload["checks"]["alembic"]["current"] == "047_review_input_snapshot"
assert payload["checks"]["alembic"]["head"] == "047_review_input_snapshot"
assert payload["checks"]["backup"]["file"] == "code_review_20990101_000000.sql.gz"
assert payload["can_continue"] is True
assert payload["checks"]["disk"]["status"] == "ok"
PY

  # 2026-10-30 的生产盲区：维护任务连续失败、恢复验证失败，巡检却仍是“全部生产关键检查通过”。
  # 用假 systemctl 复现，期望降级（不阻断：发布后会运行巡检，历史失败不能拦住发布）。
  cat > "$fake_bin/systemctl" <<'SCRIPT'
#!/usr/bin/env bash
[[ "${1:-}" == show ]] || exit 0
unit="${2:-}"; prop="${3#--property=}"
case "$unit:$prop" in
  *:LoadState) echo loaded ;;
  prism-maintenance.service:ActiveState|prism-verify-backup.service:ActiveState) echo failed ;;
  prism-maintenance.service:Result|prism-verify-backup.service:Result) echo exit-code ;;
  prism-maintenance.service:ExecMainStatus|prism-verify-backup.service:ExecMainStatus) echo 1 ;;
  prism-maintenance.service:ExecMainExitTimestamp) echo "Fri 2026-10-30 04:30:00 CST" ;;
  prism-verify-backup.service:ExecMainExitTimestamp) echo "Sun 2026-10-25 03:18:29 CST" ;;
  *:ActiveState) echo inactive ;;
  *) echo "" ;;
esac
SCRIPT
  chmod +x "$fake_bin/systemctl"
  PATH="$fake_bin:$PATH" \
    FAKE_DOCKER_LOG="$workspace/docker-ops.log" \
    DEPLOY_ENV_FILE="$env_file" \
    BACKUP_DIR="$backup_dir" \
    BACKUP_MAX_AGE_HOURS=48 \
    OPS_MEMORY_MAX_PERCENT=100 \
    OPS_MEMORY_CRITICAL_PERCENT=100 \
    OPS_MAINTENANCE_LOG_DIR="$workspace/no-such-maintenance-logs" \
    OPS_HTTPS_REQUIRED=FALSE \
    ./ops-check.sh > "$workspace/ops-scheduled-failed.json"
  python3 - "$workspace/ops-scheduled-failed.json" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    payload = json.load(source)
assert payload["status"] == "degraded", payload["status"]
assert payload["can_continue"] is True
assert payload["blocking_checks"] == []
assert payload["summary"] != "全部生产关键检查通过"
assert "定时任务存在问题" in payload["summary"]
for name in ("maintenance", "restore_verification"):
    check = payload["checks"][name]
    assert check["ok"] is False and check["status"] == "degraded", check
    assert check["job_state"] == "failed" and check["result"] == "exit-code" and check["exit_status"] == "1"
assert payload["checks"]["disk"]["status"] == "ok" and payload["checks"]["memory"]["status"] == "ok"
codes = {item["code"] for item in payload["actions"]}
assert {"maintenance_review", "restore_verify_review"} <= codes
assert all(item["requires_human"] is True for item in payload["actions"] if item["code"] in {"maintenance_review", "restore_verify_review"})
PY
  rm -f "$fake_bin/systemctl"

  PATH="$fake_bin:$PATH" \
    FAKE_DOCKER_LOG="$workspace/docker-ops.log" \
    FAKE_DF_PERCENT=87 \
    DEPLOY_ENV_FILE="$env_file" \
    BACKUP_DIR="$backup_dir" \
    BACKUP_MAX_AGE_HOURS=48 \
    OPS_DISK_MAX_PERCENT=85 \
    OPS_DISK_CRITICAL_PERCENT=95 \
    OPS_MEMORY_MAX_PERCENT=100 \
    OPS_MEMORY_CRITICAL_PERCENT=100 \
    OPS_HTTPS_REQUIRED=FALSE \
    ./ops-check.sh > "$workspace/ops-resource-degraded.json"
  python3 - "$workspace/ops-resource-degraded.json" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    payload = json.load(source)
assert payload["status"] == "degraded"
assert payload["can_continue"] is True
assert payload["checks"]["disk"]["ok"] is False
assert payload["checks"]["disk"]["status"] == "degraded"
assert any(item["code"] == "disk_cleanup_review" for item in payload["actions"])
PY

  PATH="$fake_bin:$PATH" \
    FAKE_DOCKER_LOG="$workspace/docker-ops.log" \
    FAKE_DF_PERCENT=85 \
    DEPLOY_ENV_FILE="$env_file" \
    BACKUP_DIR="$backup_dir" \
    BACKUP_MAX_AGE_HOURS=48 \
    OPS_DISK_MAX_PERCENT=85 \
    OPS_DISK_CRITICAL_PERCENT=95 \
    OPS_MEMORY_MAX_PERCENT=100 \
    OPS_MEMORY_CRITICAL_PERCENT=100 \
    OPS_HTTPS_REQUIRED=FALSE \
    ./ops-check.sh > "$workspace/ops-resource-warning-boundary.json"
  python3 - "$workspace/ops-resource-warning-boundary.json" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    payload = json.load(source)
assert payload["status"] == "degraded"
assert payload["can_continue"] is True
assert payload["checks"]["disk"]["status"] == "degraded"
PY

  set +e
  PATH="$fake_bin:$PATH" \
    FAKE_DOCKER_LOG="$workspace/docker-ops.log" \
    FAKE_DF_PERCENT=95 \
    DEPLOY_ENV_FILE="$env_file" \
    BACKUP_DIR="$backup_dir" \
    BACKUP_MAX_AGE_HOURS=48 \
    OPS_DISK_MAX_PERCENT=85 \
    OPS_DISK_CRITICAL_PERCENT=95 \
    OPS_MEMORY_MAX_PERCENT=100 \
    OPS_MEMORY_CRITICAL_PERCENT=100 \
    OPS_HTTPS_REQUIRED=FALSE \
    ./ops-check.sh > "$workspace/ops-resource-critical.json"
  exit_code=$?
  set -e
  [[ "$exit_code" -eq 1 ]] || {
    printf 'ops-check 临界磁盘退出码错误: %s\n' "$exit_code" >&2
    exit 1
  }
  python3 - "$workspace/ops-resource-critical.json" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    payload = json.load(source)
assert payload["status"] == "error"
assert payload["can_continue"] is False
assert payload["checks"]["disk"]["status"] == "error"
PY

  # 隔离采集失败：只替换采集结果这一输入，不替换状态判定/反馈/门禁。
  mkdir -p "$workspace/ops-probe-failure/lib"
  cp lib/common.sh lib/unit_health.sh "$workspace/ops-probe-failure/lib/"
  python3 - "$workspace/ops-probe-failure/ops-check.sh" <<'PYTHON'
from pathlib import Path
import sys
source = Path('ops-check.sh').read_text()
assert 'memory_used="$(memory_used_percent)"' in source
Path(sys.argv[1]).write_text(source.replace('memory_used="$(memory_used_percent)"', 'memory_used=-1'))
PYTHON
  set +e
  PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$workspace/docker-ops.log" \
    FAKE_DF_PERCENT=unavailable DEPLOY_ENV_FILE="$env_file" \
    BACKUP_DIR="$backup_dir" OPS_HTTPS_REQUIRED=FALSE \
    bash "$workspace/ops-probe-failure/ops-check.sh" > "$workspace/ops-probe-failure.json"
  exit_code=$?
  set -e
  [[ "$exit_code" == 1 ]]
  python3 - "$workspace/ops-probe-failure.json" <<'PYTHON'
import json, sys
payload = json.load(open(sys.argv[1]))
assert payload['can_continue'] is False
for kind in ('disk', 'memory'):
    assert payload['checks'][kind]['used_percent'] == -1
    assert kind in payload['blocking_checks']
    action = next(item for item in payload['actions'] if item['code'] == kind + '_probe_repair')
    assert '未能取得' in action['message'] and '重试巡检' in action['message']
    assert '-1%' not in action['message']
PYTHON

  set +e
  PATH="$fake_bin:$PATH" \
    FAKE_DOCKER_LOG="$workspace/docker-ops.log" \
    DEPLOY_ENV_FILE="$env_file" \
    BACKUP_DIR="$workspace/missing-backups" \
    OPS_DISK_MAX_PERCENT=100 \
    OPS_MEMORY_MAX_PERCENT=100 \
    OPS_HTTPS_REQUIRED=FALSE \
    ./ops-check.sh > "$degraded_file"
  exit_code=$?
  set -e
  [[ "$exit_code" -eq 1 ]] || {
    printf 'ops-check 缺失备份退出码错误: %s\n' "$exit_code" >&2
    exit 1
  }
  python3 - "$degraded_file" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    payload = json.load(source)
assert payload["status"] == "error"
assert payload["checks"]["backup"]["ok"] is False
assert payload["checks"]["https"]["mode"] == "skipped"
assert payload["checks"]["https"]["ok"] is True
PY

  set +e
  ./ops-check.sh --unexpected > "$error_file"
  exit_code=$?
  set -e
  [[ "$exit_code" -eq 2 ]] || {
    printf 'ops-check 未知参数退出码错误: %s\n' "$exit_code" >&2
    exit 1
  }
  python3 - "$error_file" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    payload = json.load(source)
assert payload["status"] == "error"
assert payload["checks"]["preflight"]["ok"] is False
PY
}

# 执行 cleanup 默认 dry-run 与显式 apply 的保护模拟。
# 参数: $1 fake bin 目录；$2 测试根目录。
# 返回: 所有断言通过时返回 0。
run_cleanup_simulation() {
  local fake_bin="$1"
  local workspace="$2"
  local release_dir="$workspace/releases"
  local docker_log="$workspace/docker-cleanup.log"
  local dry_output="$workspace/cleanup-dry-run.log"
  local apply_output="$workspace/cleanup-apply.log"
  local invalid_output="$workspace/cleanup-invalid.log"
  local sandbox_env="$workspace/sandbox.env"
  local next_sandbox_env="$workspace/sandbox-next.env"
  local half_sandbox_env="$workspace/sandbox-half.env"
  local missing_sandbox_env="$workspace/sandbox-missing.env"
  local stateful_image_state="$workspace/playwright-images.state"
  local process_root="$workspace/proc"
  local process_pid=4242
  local state_count
  local tag_line
  local prune_line

  mkdir -p "$release_dir"
  cat > "$release_dir/current.env" <<'STATE'
BACKEND_RELEASE=be-current
FRONTEND_RELEASE=fe-current
STATE
  cat > "$release_dir/previous.env" <<'STATE'
BACKEND_RELEASE=be-previous
FRONTEND_RELEASE=fe-previous
STATE
  : > "$release_dir/rollback-from-20260708.env"
  : > "$release_dir/rollback-from-20260709.env"
  : > "$release_dir/rollback-from-20260710.env"
  cat > "$sandbox_env" <<'ENV'
PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright/mcp@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
PLAYWRIGHT_IMAGE_DIGEST=sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
ENV
  cat > "$next_sandbox_env" <<'ENV'
PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright/mcp@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
PLAYWRIGHT_IMAGE_DIGEST=sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
ENV
  cat > "$half_sandbox_env" <<'ENV'
PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright/mcp@sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc
ENV
  cat > "$missing_sandbox_env" <<'ENV'
PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright/mcp@sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc
PLAYWRIGHT_IMAGE_DIGEST=sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc
ENV
  cat > "$fake_bin/systemctl" <<'SCRIPT'
#!/usr/bin/env bash
set -eu
[[ "$*" == *'show prism-sandbox-executor.service'* ]]
case "$*" in
  *MainPID*) printf '%s\n' "${FAKE_SANDBOX_PID:-0}" ;;
  *EnvironmentFiles*) printf '%s (ignore_errors=no)\n' "${FAKE_SANDBOX_ENV_FILE:?}" ;;
esac
SCRIPT
  chmod +x "$fake_bin/systemctl"

  if PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" RELEASE_STATE_DIR="$release_dir" \
    SANDBOX_ENV_FILE="$sandbox_env" ./cleanup.sh --cache-until 7d > "$invalid_output" 2>&1; then
    printf 'cleanup 接受了 Docker 不支持的天数时长\n' >&2
    exit 1
  fi
  assert_contains "$invalid_output" '缓存年龄格式必须类似 168h'

  : > "$docker_log"
  PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" RELEASE_STATE_DIR="$release_dir" \
    FAKE_SANDBOX_ENV_FILE="$sandbox_env" \
    ./cleanup.sh --keep-release-images 1 --keep-release-states 1 > "$workspace/cleanup-systemd.log"
  assert_contains "$workspace/cleanup-systemd.log" "使用沙箱 systemd 单元环境文件: $sandbox_env"
  assert_contains "$workspace/cleanup-systemd.log" 'DRY-RUN docker image tag mcr.microsoft.com/playwright/mcp@sha256:'
  assert_not_contains "$docker_log" 'image tag'

  : > "$docker_log"
  PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" RELEASE_STATE_DIR="$release_dir" \
    SANDBOX_ENV_FILE="$sandbox_env" \
    ./cleanup.sh --keep-release-images 1 --keep-release-states 1 > "$dry_output"
  assert_contains "$dry_output" 'DRY-RUN docker image rm prism-backend:be-old'
  assert_contains "$dry_output" 'DRY-RUN docker image rm prism-frontend:fe-old'
  assert_contains "$dry_output" 'DRY-RUN docker image tag mcr.microsoft.com/playwright/mcp@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa prism-sandbox-playwright:protected-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  assert_contains "$dry_output" 'dry-run 完成'
  assert_not_contains "$docker_log" 'image rm'
  assert_not_contains "$docker_log" 'image tag'
  assert_not_contains "$docker_log" 'image prune'
  assert_not_contains "$docker_log" 'builder prune'
  state_count="$(find "$release_dir" -maxdepth 1 -type f -name 'rollback-from-*.env' | wc -l | tr -d ' ')"
  [[ "$state_count" == "3" ]] || {
    printf 'cleanup dry-run 意外删除历史状态\n' >&2
    exit 1
  }

  : > "$docker_log"
  PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" RELEASE_STATE_DIR="$release_dir" \
    SANDBOX_ENV_FILE="$sandbox_env" \
    ./cleanup.sh --apply --keep-release-images 1 --keep-release-states 1 > "$apply_output"
  assert_contains "$docker_log" 'image rm prism-backend:be-old'
  assert_contains "$docker_log" 'image rm prism-frontend:fe-old'
  assert_contains "$docker_log" 'image tag mcr.microsoft.com/playwright/mcp@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa prism-sandbox-playwright:protected-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  assert_contains "$docker_log" 'image prune --force --filter until=168h'
  assert_contains "$docker_log" 'builder prune --force --filter until=168h'
  tag_line="$(grep -Fn 'image tag mcr.microsoft.com/playwright/mcp@sha256:' "$docker_log" | cut -d: -f1)"
  prune_line="$(grep -Fn 'image prune --force' "$docker_log" | cut -d: -f1)"
  [[ -n "$tag_line" && -n "$prune_line" && "$tag_line" -lt "$prune_line" ]] || {
    printf 'cleanup 未在 image prune 之前保护 Playwright 镜像\n' >&2
    exit 1
  }
  for protected in \
    prism-backend:be-current prism-backend:be-previous prism-backend:be-running prism-backend:be-new \
    prism-frontend:fe-current prism-frontend:fe-previous prism-frontend:fe-running prism-frontend:fe-new; do
    if grep -Fq -- "image rm $protected" "$docker_log"; then
      printf 'cleanup 删除了受保护镜像: %s\n' "$protected" >&2
      exit 1
    fi
  done
  state_count="$(find "$release_dir" -maxdepth 1 -type f -name 'rollback-from-*.env' | wc -l | tr -d ' ')"
  [[ "$state_count" == "1" ]] || {
    printf 'cleanup 历史状态保留数错误: %s\n' "$state_count" >&2
    exit 1
  }
  [[ -f "$release_dir/rollback-from-20260710.env" ]] || {
    printf 'cleanup 未保留最新历史状态\n' >&2
    exit 1
  }
  [[ ! -e "$release_dir/.maintenance.lock" ]] || {
    printf 'cleanup 未释放发布互斥锁\n' >&2
    exit 1
  }
  assert_contains "$apply_output" '受控清理完成'

  : > "$docker_log"
  PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" RELEASE_STATE_DIR="$release_dir" \
    SANDBOX_ENV_FILE="$next_sandbox_env" \
    ./cleanup.sh --apply --keep-release-images 999 --keep-release-states 999 > "$workspace/cleanup-next.log"
  assert_contains "$docker_log" 'image tag mcr.microsoft.com/playwright/mcp@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb prism-sandbox-playwright:protected-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'

  mkdir -p "$process_root/$process_pid"
  printf 'PLAYWRIGHT_IMAGE=mcr.microsoft.com/playwright/mcp@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\0PLAYWRIGHT_IMAGE_DIGEST=sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\0' \
    > "$process_root/$process_pid/environ"
  cat > "$stateful_image_state" <<'STATE'
image sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
image sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb
image sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc
STATE
  : > "$docker_log"
  PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" RELEASE_STATE_DIR="$release_dir" \
    PROC_ROOT="$process_root" FAKE_SANDBOX_PID="$process_pid" FAKE_SANDBOX_ENV_FILE="$next_sandbox_env" \
    FAKE_DOCKER_SCENARIO=playwright_stateful FAKE_PLAYWRIGHT_STATE_FILE="$stateful_image_state" \
    ./cleanup.sh --apply --keep-release-images 999 --keep-release-states 999 > "$workspace/cleanup-stateful.log"
  assert_contains "$docker_log" 'image tag mcr.microsoft.com/playwright/mcp@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa prism-sandbox-playwright:protected-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  assert_contains "$docker_log" 'image tag mcr.microsoft.com/playwright/mcp@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb prism-sandbox-playwright:protected-bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  assert_contains "$stateful_image_state" 'image sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
  assert_contains "$stateful_image_state" 'image sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
  assert_not_contains "$stateful_image_state" 'image sha256:cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc'

  : > "$docker_log"
  if PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" RELEASE_STATE_DIR="$release_dir" \
    PROC_ROOT="$process_root" FAKE_SANDBOX_PID=4243 FAKE_SANDBOX_ENV_FILE="$next_sandbox_env" \
    ./cleanup.sh --apply > "$workspace/cleanup-unreadable-process.log" 2>&1; then
    printf 'cleanup 接受了不可读的运行中执行器进程环境\n' >&2
    exit 1
  fi
  assert_contains "$workspace/cleanup-unreadable-process.log" '运行中沙箱执行器的进程环境不可读'
  assert_not_contains "$docker_log" 'image rm'
  assert_not_contains "$docker_log" 'image tag'
  assert_not_contains "$docker_log" 'image prune'
  assert_not_contains "$docker_log" 'builder prune'

  : > "$docker_log"
  if PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" RELEASE_STATE_DIR="$release_dir" \
    SANDBOX_ENV_FILE="$half_sandbox_env" \
    ./cleanup.sh --apply > "$workspace/cleanup-half.log" 2>&1; then
    printf 'cleanup 接受了半配置的 Playwright 镜像\n' >&2
    exit 1
  fi
  assert_not_contains "$docker_log" 'image rm'
  assert_not_contains "$docker_log" 'image prune'
  assert_not_contains "$docker_log" 'builder prune'

  : > "$docker_log"
  if PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" RELEASE_STATE_DIR="$release_dir" \
    FAKE_DOCKER_SCENARIO=missing_playwright SANDBOX_ENV_FILE="$missing_sandbox_env" \
    ./cleanup.sh --apply > "$workspace/cleanup-missing.log" 2>&1; then
    printf 'cleanup 接受了缺失的 Playwright 镜像\n' >&2
    exit 1
  fi
  assert_not_contains "$docker_log" 'image rm'
  assert_not_contains "$docker_log" 'image tag'
  assert_not_contains "$docker_log" 'image prune'
  assert_not_contains "$docker_log" 'builder prune'
}

# 真实运行备份验证脚本，覆盖维护锁、强制边车文件和 024 缺表拒绝路径。
# 参数: $1 fake bin 目录；$2 测试根目录。
# 返回: 所有 fail-closed 断言通过时返回 0。
run_verify_backup_guard_simulation() {
  local fake_bin="$1"
  local workspace="$2/verify-backup"
  local env_file="$workspace/deploy.env"
  local backup_file="$workspace/code_review_20990102_000000.sql.gz"
  local checksum_file="$backup_file.sha256"
  local metadata_file="$backup_file.meta"
  local lock_dir="$workspace/.maintenance.lock"
  local docker_log="$workspace/docker.log"
  local output_file="$workspace/output.log"
  local checksum

  mkdir -p "$workspace"
  cat > "$env_file" <<'ENV'
APP_DOMAIN=example.test
MYSQL_ROOT_PASSWORD=RootCredentialForTests2026Alpha01
MYSQL_PASSWORD=AppCredentialForTests2026Beta002
ENV
  printf '%s\n' 'CREATE TABLE healthcheck(id INT);' | gzip -c > "$backup_file"
  : > "$docker_log"

  mkdir "$lock_dir"
  if env PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" \
    DEPLOY_ENV_FILE="$env_file" MAINTENANCE_LOCK_DIR="$lock_dir" \
    VERIFY_MIN_HOST_AVAILABLE_MB=0 \
    ./verify-backup.sh "$backup_file" > "$output_file" 2>&1; then
    printf 'verify-backup 未拒绝已占用的共享维护锁\n' >&2
    exit 1
  fi
  assert_contains "$output_file" '检测到并发任务或遗留锁'
  rmdir "$lock_dir"

  if env PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" \
    DEPLOY_ENV_FILE="$env_file" MAINTENANCE_LOCK_DIR="$lock_dir" \
    VERIFY_MIN_HOST_AVAILABLE_MB=0 \
    ./verify-backup.sh "$backup_file" > "$output_file" 2>&1; then
    printf 'verify-backup 未拒绝缺少 checksum 的备份\n' >&2
    exit 1
  fi
  assert_contains "$output_file" '备份缺少校验和文件'
  [[ ! -e "$lock_dir" ]] || {
    printf 'verify-backup checksum 失败后未释放维护锁\n' >&2
    exit 1
  }

  checksum="$(file_sha256 "$backup_file")"
  printf '%s  %s\n' "$checksum" "$(basename "$backup_file")" > "$checksum_file"
  if env PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" \
    DEPLOY_ENV_FILE="$env_file" MAINTENANCE_LOCK_DIR="$lock_dir" \
    VERIFY_MIN_HOST_AVAILABLE_MB=0 \
    ./verify-backup.sh "$backup_file" > "$output_file" 2>&1; then
    printf 'verify-backup 未拒绝缺少 meta 的备份\n' >&2
    exit 1
  fi
  assert_contains "$output_file" '备份缺少元数据文件'
  [[ ! -e "$lock_dir" ]] || {
    printf 'verify-backup meta 失败后未释放维护锁\n' >&2
    exit 1
  }

  cat > "$metadata_file" <<META
format_version=2
created_at_utc=20990102T000000Z
reason=test
git_sha=0000000000000000000000000000000000000000
alembic_revision=024
table_count=25
archive_row_count=0
archive_blob_bytes=0
sha256=$checksum
file=$(basename "$backup_file")
META
  if env PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" \
    DEPLOY_ENV_FILE="$env_file" MAINTENANCE_LOCK_DIR="$lock_dir" \
    VERIFY_DB_CONTAINER=cr_mysql VERIFY_MIN_HOST_AVAILABLE_MB=0 \
    ./verify-backup.sh "$backup_file" > "$output_file" 2>&1; then
    printf 'verify-backup 未拒绝生产 MySQL 恢复目标\n' >&2
    exit 1
  fi
  assert_contains "$output_file" '拒绝在生产 MySQL 容器中执行备份恢复验证'
  [[ ! -e "$lock_dir" ]] || {
    printf 'verify-backup 生产库拒绝后未释放维护锁\n' >&2
    exit 1
  }

  if env PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" \
    FAKE_DOCKER_SCENARIO=verify_missing_024 DEPLOY_ENV_FILE="$env_file" \
    MAINTENANCE_LOCK_DIR="$lock_dir" VERIFY_MIN_TABLES=20 \
    VERIFY_MIN_HOST_AVAILABLE_MB=0 \
    ./verify-backup.sh "$backup_file" > "$output_file" 2>&1; then
    printf 'verify-backup 未拒绝 revision 024 缺少隔离归档表\n' >&2
    exit 1
  fi
  assert_contains "$output_file" '024 及以上备份缺少隔离源码归档表'
  assert_contains "$docker_log" 'CREATE DATABASE'
  assert_contains "$docker_log" 'DROP DATABASE'
  assert_contains "$docker_log" 'exec cr_testdb'
  assert_not_contains "$docker_log" 'compose exec -T mysql'
  [[ ! -e "$lock_dir" ]] || {
    printf 'verify-backup 024 缺表失败后未释放维护锁\n' >&2
    exit 1
  }
}

# 真实运行备份脚本，注入归档统计漂移并断言不发布任何备份工件。
# 参数: $1 fake bin 目录；$2 测试根目录。
# 返回: 漂移被拒绝且临时文件、锁均清理时返回 0。
run_backup_archive_drift_simulation() {
  local fake_bin="$1"
  local workspace="$2/backup-drift"
  local output_dir="$workspace/output"
  local env_file="$workspace/deploy.env"
  local lock_dir="$workspace/.maintenance.lock"
  local docker_log="$workspace/docker.log"
  local state_file="$workspace/stats-count"
  local output_file="$workspace/output.log"
  local env_keys_file="$workspace/client-env-keys"
  local temporary_dir="$workspace/tmp"

  mkdir -p "$workspace" "$output_dir" "$temporary_dir"
  write_strong_database_test_env "$env_file"
  cat >> "$env_file" <<'ENV'
MYSQL_DATABASE=code_review
DEEPSEEK_API_KEY=must-not-enter-mysql-client
ENV
  : > "$docker_log"
  if env PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" \
    FAKE_DOCKER_SCENARIO=backup_archive_drift FAKE_BACKUP_STATE="$state_file" \
    FAKE_BACKUP_ENV_KEYS="$env_keys_file" TMPDIR="$temporary_dir" \
    DEPLOY_ENV_FILE="$env_file" BACKUP_DIR="$output_dir" BACKUP_RETENTION_DAYS=0 \
    MAINTENANCE_LOCK_DIR="$lock_dir" \
    ./backup.sh --reason test-drift > "$output_file" 2>&1; then
    printf 'backup 未拒绝备份期间的隔离归档统计漂移\n' >&2
    exit 1
  fi
  assert_contains "$output_file" '隔离归档统计在备份期间发生变化'
  assert_contains "$docker_log" 'inspect --format {{.Image}} cid-mysql'
  assert_contains "$docker_log" 'run --rm --network container:cid-mysql --memory 512m --env-file'
  assert_contains "$docker_log" "sha256:$(printf '%064d' 0 | tr '0' 'a')"
  if awk '/mysqldump/ && /compose exec/ { found=1 } END { exit !found }' "$docker_log"; then
    printf 'backup 仍在 MySQL daemon 容器中启动 mysqldump\n' >&2
    exit 1
  fi
  [[ "$(cat "$env_keys_file")" == $'MYSQL_ROOT_PASSWORD\nMYSQL_DATABASE' ]] || {
    printf 'mysqldump one-off 容器收到的环境变量超出最小凭据集合\n' >&2
    exit 1
  }
  [[ -z "$(find "$temporary_dir" -maxdepth 1 -type f -print -quit)" ]] || {
    printf 'backup 退出后未清理 mysqldump 临时凭据文件\n' >&2
    exit 1
  }
  [[ "$(cat "$state_file")" == "2" ]] || {
    printf 'backup 未在 dump 前后各读取一次隔离归档统计\n' >&2
    exit 1
  }
  [[ -z "$(find "$output_dir" -maxdepth 1 -type f -print -quit)" ]] || {
    printf 'backup 统计漂移后发布了备份或边车文件\n' >&2
    exit 1
  }
  [[ ! -e "$lock_dir" ]] || {
    printf 'backup 统计漂移后未释放维护锁\n' >&2
    exit 1
  }

  : > "$docker_log"
  if env PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" \
    FAKE_DOCKER_SCENARIO=backup_archive_drift FAKE_BACKUP_STATE="$state_file" \
    FAKE_BACKUP_ENV_KEYS="$env_keys_file" FAKE_BACKUP_CLIENT_FAIL=1 TMPDIR="$temporary_dir" \
    DEPLOY_ENV_FILE="$env_file" BACKUP_DIR="$output_dir" BACKUP_RETENTION_DAYS=0 \
    MAINTENANCE_LOCK_DIR="$lock_dir" \
    ./backup.sh --reason test-client-failure > "$output_file" 2>&1; then
    printf 'backup 未传播隔离 mysqldump 客户端失败\n' >&2
    exit 1
  fi
  assert_contains "$output_file" 'simulated mysqldump client failure'
  [[ -z "$(find "$temporary_dir" -maxdepth 1 -type f -print -quit)" ]] || {
    printf 'mysqldump 客户端失败后未清理临时凭据文件\n' >&2
    exit 1
  }
  [[ -z "$(find "$output_dir" -maxdepth 1 -type f -print -quit)" ]] || {
    printf 'mysqldump 客户端失败后发布了备份或边车文件\n' >&2
    exit 1
  }
  [[ ! -e "$lock_dir" ]] || {
    printf 'mysqldump 客户端失败后未释放维护锁\n' >&2
    exit 1
  }
}

# 在临时副本中注入首次导入失败，验证 restore EXIT trap 自动回填安全备份。
# 参数: $1 测试根目录。
# 返回: 回填、服务恢复、嵌套锁和锁释放断言全部通过时返回 0。
run_restore_failure_simulation() {
  local workspace="$1/restore-failure"
  local fake_bin="$workspace/bin"
  local target_backup="$workspace/target.sql.gz"
  local lock_dir="$workspace/.maintenance.lock"
  local docker_log="$workspace/docker.log"
  local child_log="$workspace/children.log"
  local state_file="$workspace/import-count"
  local output_file="$workspace/output.log"
  local exit_code

  mkdir -p "$workspace/lib" "$fake_bin"
  cp restore.sh "$workspace/restore.sh"
  cp lib/common.sh "$workspace/lib/common.sh"
  write_restore_fake_docker "$fake_bin/docker"
  write_strong_database_test_env "$workspace/.env"
  cat >> "$workspace/.env" <<'ENV'
APP_RELEASE=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
APP_VERSION=3.8.2
BACKEND_RELEASE=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
FRONTEND_RELEASE=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
ENV
  mkdir -p "$workspace/releases"
  cat > "$workspace/releases/current.env" <<'STATE'
RELEASE_SHA=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
APP_VERSION=3.8.2
BACKEND_RELEASE=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
FRONTEND_RELEASE=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
STATE
  printf '%s\n' 'CREATE TABLE restored(id INT);' | gzip -c > "$target_backup"
  : > "$docker_log"
  : > "$child_log"

  cat > "$workspace/verify-backup.sh" <<'SCRIPT'
#!/usr/bin/env bash
set -eu
[[ "${PRISM_MAINTENANCE_LOCK_HELD:-0}" == "1" ]]
[[ -d "${MAINTENANCE_LOCK_DIR:?}" ]]
printf 'verify:%s\n' "$1" >> "${FAKE_RESTORE_CHILD_LOG:?}"
SCRIPT
  cat > "$workspace/backup.sh" <<'SCRIPT'
#!/usr/bin/env bash
set -eu
[[ "${PRISM_MAINTENANCE_LOCK_HELD:-0}" == "1" ]]
[[ -d "${MAINTENANCE_LOCK_DIR:?}" ]]
safety_backup="$PWD/safety.sql.gz"
printf '%s\n' 'CREATE TABLE safety(id INT);' | gzip -c > "$safety_backup"
printf 'backup\n' >> "${FAKE_RESTORE_CHILD_LOG:?}"
printf '%s\n' "$safety_backup"
SCRIPT
  chmod +x "$workspace/restore.sh" "$workspace/verify-backup.sh" "$workspace/backup.sh"

  set +e
  env PATH="$fake_bin:$PATH" DEPLOY_ENV_FILE=.env \
    MAINTENANCE_LOCK_DIR="$lock_dir" BACKEND_HEALTH_TIMEOUT=1 \
    FAKE_DOCKER_LOG="$docker_log" FAKE_RESTORE_STATE="$state_file" \
    FAKE_RESTORE_CHILD_LOG="$child_log" RELEASE_STATE_DIR="$workspace/releases" \
    FAKE_RELEASE_WORKSPACE="$workspace" FAKE_RELEASE_MODE=restore_import_failure \
    "$workspace/restore.sh" "$target_backup" --confirm RESTORE_PRODUCTION \
    > "$output_file" 2>&1
  exit_code=$?
  set -e

  [[ "$exit_code" == "42" ]] || {
    printf 'restore 故障注入退出码错误: %s\n' "$exit_code" >&2
    exit 1
  }
  assert_contains "$output_file" '恢复事务失败，正在回填事前安全备份'
  assert_contains "$output_file" '已回填事前数据并恢复 Backend'
  [[ "$(cat "$state_file")" == "2" ]] || {
    printf 'restore 未执行目标导入和安全备份回填两次导入\n' >&2
    exit 1
  }
  [[ "$(grep -Fc -- 'compose stop backend' "$docker_log")" == "2" ]] || {
    printf 'restore 回填前未再次停止 Backend\n' >&2
    exit 1
  }
  assert_contains "$docker_log" 'compose up -d --no-deps --no-build --pull never backend'
  [[ "$(grep -c '^verify:' "$child_log")" == "2" ]] || {
    printf 'restore 未在共享锁内验证目标与安全备份\n' >&2
    exit 1
  }
  [[ "$(grep -c '^backup$' "$child_log")" == "1" ]] || {
    printf 'restore 未在共享锁内创建一次安全备份\n' >&2
    exit 1
  }
  [[ ! -e "$lock_dir" ]] || {
    printf 'restore 自动回填后未释放维护锁\n' >&2
    exit 1
  }
}

# 注入应用切换后的冒烟失败，验证 deploy 显式失败路径必定进入应用回滚。
# 参数: $1 测试根目录。
# 返回: 回滚被调用、pending 被保留且锁释放时返回 0。
run_deploy_failure_rollback_simulation() {
  local workspace="$1/deploy-failure"
  local repo="$workspace/repo"
  local fake_bin="$workspace/bin"
  local state_dir="$workspace/release-state"
  local lock_dir="$workspace/.maintenance.lock"
  local backup_file="$workspace/pre-deploy.sql.gz"
  local docker_log="$workspace/docker.log"
  local rollback_log="$workspace/rollback.log"
  local output_file="$workspace/output.log"
  local release_sha
  local exit_code

  mkdir -p "$repo/deploy/lib" "$repo/backend/alembic" "$fake_bin" "$state_dir"
  cp deploy.sh "$repo/deploy/deploy.sh"
  cp lib/common.sh "$repo/deploy/lib/common.sh"
  cp lib/alembic_revision_compatibility.py "$repo/deploy/lib/alembic_revision_compatibility.py"
  cp lib/chat_authority_schema_compatibility.py "$repo/deploy/lib/chat_authority_schema_compatibility.py"
  cp lib/billing_evidence_compatibility.py lib/billing_evidence_schema_compatibility.py lib/wallet_subscription_schema_compatibility.py "$repo/deploy/lib/"
  cp -R ../backend/alembic/versions "$repo/backend/alembic/"
  printf '%s\n' '3.7.0' > "$repo/VERSION"
  printf '%s\n' 'test database' > "$repo/backend/GeoLite2-City.mmdb"
  write_strong_database_test_env "$repo/deploy/.env"
  write_frontend_tls_test_assets "$repo/deploy"
  printf 'GEOLITE_DB_HOST_PATH=%s\n' "$repo/backend/GeoLite2-City.mmdb" >> "$repo/deploy/.env"
  printf '%s\n' 'services: {}' > "$repo/deploy/docker-compose.yml"
  printf '%s\n' 'backup' | gzip -c > "$backup_file"

  cat > "$repo/deploy/backup.sh" <<SCRIPT
#!/usr/bin/env bash
printf '%s\n' '$backup_file'
SCRIPT
  cat > "$repo/deploy/verify-backup.sh" <<'SCRIPT'
#!/usr/bin/env bash
exit 0
SCRIPT
  cat > "$repo/deploy/sync-frontend-assets.sh" <<'SCRIPT'
#!/usr/bin/env bash
exit 0
SCRIPT
  cat > "$repo/deploy/rollback.sh" <<'SCRIPT'
#!/usr/bin/env bash
printf '%s\n' "$*" >> "${FAKE_ROLLBACK_LOG:?}"
exit 0
SCRIPT
  chmod +x "$repo/deploy/"*.sh

  write_release_fake_docker "$fake_bin/docker"
  cat > "$fake_bin/curl" <<'SCRIPT'
#!/usr/bin/env bash
# 应用已切换后让 backend 冒烟失败，触发自动回滚。
exit 22
SCRIPT
  chmod +x "$fake_bin/docker" "$fake_bin/curl"

  release_sha=aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa
  cat > "$fake_bin/git" <<'SCRIPT'
#!/usr/bin/env bash
set -eu
case "$*" in
  *'rev-parse --git-dir'*) printf '.git\n' ;;
  *'rev-parse'*) printf '%s\n' "${FAKE_RELEASE_SHA:?}" ;;
  *'status --porcelain'*) exit 0 ;;
  *"show ${FAKE_RELEASE_SHA:?}:VERSION"*) printf '3.7.0\n' ;;
  *) exit 97 ;;
esac
SCRIPT
  chmod +x "$fake_bin/git"
  cat > "$state_dir/current.env" <<STATE
RELEASE_SHA=$release_sha
APP_VERSION=3.7.0
BACKEND_RELEASE=$release_sha
FRONTEND_RELEASE=$release_sha
TARGET=all
BACKUP_FILE=none
ALEMBIC_REVISION=045
STATE

  : > "$docker_log"
  : > "$rollback_log"
  set +e
  env PATH="$fake_bin:$PATH" DEPLOY_ENV_FILE=.env RELEASE_STATE_DIR="$state_dir" \
    MAINTENANCE_LOCK_DIR="$lock_dir" FAKE_DOCKER_LOG="$docker_log" \
    FAKE_ROLLBACK_LOG="$rollback_log" BACKEND_HEALTH_TIMEOUT=1 \
    FAKE_RELEASE_WORKSPACE="$workspace" FAKE_RELEASE_SHA="$release_sha" \
    FAKE_RELEASE_VERSION=3.7.0 FAKE_ALEMBIC_REVISION=045_skill_asset_user_grant \
    "$repo/deploy/deploy.sh" all --revision "$release_sha" > "$output_file" 2>&1
  exit_code=$?
  set -e

  [[ "$exit_code" == "1" ]] || {
    printf 'deploy 故障注入退出码错误: %s\n' "$exit_code" >&2
    exit 1
  }
  assert_contains "$output_file" 'Backend 冒烟失败'
  assert_contains "$output_file" '应用自动回滚完成'
  assert_contains "$rollback_log" '--from-deploy-failure'
  [[ -f "$state_dir/pending.env" ]] || {
    printf 'deploy 失败后未保留 pending 状态\n' >&2
    exit 1
  }
  [[ ! -e "$lock_dir" ]] || {
    printf 'deploy 自动回滚后未释放维护锁\n' >&2
    exit 1
  }
}

# 验证沙箱镜像固化脚本默认不写入，--apply 才原子更新五个 digest。
# 参数: $1 fake bin 目录；$2 测试根目录。
# 返回: dry-run 与 apply 语义正确时返回 0。
run_sandbox_pin_simulation() {
  local fake_bin="$1"
  local workspace="$2"
  local profiles_file="$workspace/sandbox-profiles.json"
  local docker_log="$workspace/docker-sandbox-pin.log"
  local before_checksum
  local after_checksum

  cp sandbox/profiles.json "$profiles_file"
  : > "$docker_log"
  before_checksum="$(file_sha256 "$profiles_file")"
  PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" \
    sandbox/pin-profiles.sh --profiles "$profiles_file" > "$workspace/sandbox-pin-dry.log"
  after_checksum="$(file_sha256 "$profiles_file")"
  [[ "$before_checksum" == "$after_checksum" ]] || {
    printf 'sandbox pin dry-run 意外修改 profiles.json\n' >&2
    exit 1
  }
  assert_contains "$workspace/sandbox-pin-dry.log" 'dry-run：未写入 profiles.json'

  PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$docker_log" \
    sandbox/pin-profiles.sh --apply --profiles "$profiles_file" > "$workspace/sandbox-pin-apply.log"
  assert_contains "$workspace/sandbox-pin-apply.log" '已原子更新 profiles.json'
  python3 - "$profiles_file" <<'PY'
import json
import sys

with open(sys.argv[1], encoding="utf-8") as source:
    profiles = json.load(source)["profiles"]
expected = {
    "python": "sha256:" + "1" * 64,
    "node": "sha256:" + "2" * 64,
    "java": "sha256:" + "3" * 64,
    "go": "sha256:" + "4" * 64,
    "php": "sha256:" + "5" * 64,
}

assert {language: profile["digest"] for language, profile in profiles.items()} == expected
PY
}

# 在完整 Shell 集成回归中标记阶段边界，CI 失败时能定位具体异常场景。
# 参数: $1 阶段名；$2..$N 测试函数及参数。
# 返回: 子测试成功时返回 0；失败时报告阶段并保留原退出码。
run_deploy_test_stage() {
  local stage="$1" status
  shift
  printf 'deploy regression stage: %s\n' "$stage"
  if "$@"; then
    printf 'PASS deploy regression stage: %s\n' "$stage"
  else
    status=$?
    printf 'FAIL deploy regression stage: %s (exit=%s)\n' "$stage" "$status" >&2
    return "$status"
  fi
}

# 静态验证 systemd 模板并渲染占位符。
# 参数: $1 输出目录。
# 返回: 模板完整且渲染成功时返回 0。
verify_systemd_templates() {
  local output_dir="$1"
  local escaped_deploy_dir
  local template
  local output

  assert_contains systemd/prism-backup.service.in 'ExecStart=@DEPLOY_DIR@/backup.sh --reason scheduled'
  assert_contains systemd/prism-verify-backup.service.in 'ExecStart=@DEPLOY_DIR@/verify-backup.sh'
  assert_contains systemd/prism-ops-check.service.in 'ExecStart=@DEPLOY_DIR@/ops-check.sh'
  assert_contains systemd/prism-cert-renew.service.in 'ExecStart=@DEPLOY_DIR@/renew-cert.sh'
  assert_contains systemd/prism-cert-renew.service.in 'TimeoutStartSec=20min'
  assert_contains systemd/prism-security-block.service.in 'prism_security_block.py --reconcile'
  assert_contains systemd/prism-security-block.timer 'OnUnitActiveSec=60s'
  assert_contains systemd/install.sh 'prism-security-block.service'
  assert_contains systemd/install.sh 'prism-security-block.timer'
  assert_contains systemd/install.sh 'active-$timer'
  assert_contains systemd/install.sh 'enabled-$timer'
  assert_contains systemd/install.sh 'security_block_service_was_active'
  assert_contains systemd/install.sh 'executor_was_enabled'
  assert_contains systemd/prism-ops-executor.service.in 'Group=prism-ops'
  assert_contains systemd/prism-ops-executor.service.in 'RuntimeDirectoryMode=0710'
  assert_not_contains systemd/prism-ops-executor.service.in 'EnvironmentFile='
  assert_not_contains systemd/prism-security-block.service.in 'EnvironmentFile='
  assert_contains systemd/prism-ops-executor.service.in 'RuntimeDirectoryPreserve=restart'
  assert_contains systemd/prism-ops-executor.service.in 'UMask=0007'
  assert_contains systemd/install.sh 'groupadd --system --gid 991 prism-ops'
  assert_contains systemd/install.sh 'systemctl restart prism-ops-executor.service'
  assert_contains systemd/install.sh 'systemctl show prism-ops-executor.service --property=WorkingDirectory --value'
  assert_contains systemd/install.sh 'systemctl show prism-ops-executor.service --property=EnvironmentFiles --value'
  assert_contains systemd/install.sh 'systemctl show prism-security-block.service --property=EnvironmentFiles --value'
  assert_contains systemd/install.sh '[[ -z "$environment_files" ]]'
  assert_contains docker-compose.yml 'cap_drop:'
  assert_contains docker-compose.yml 'no-new-privileges:true'
  assert_contains systemd/install.sh 'systemctl show prism-ops-executor.service --property=ExecStart --value'
  assert_contains systemd/install.sh 'readlink -f "/proc/$main_pid/cwd"'
  assert_contains systemd/install.sh 'systemd 单元安装失败，已恢复变更前的 unit 和执行器状态。'
  assert_contains deploy.sh './systemd/install.sh --apply --deploy-dir "$(pwd -P)"'
  assert_contains deploy.sh 'systemd 重绑后的生产巡检仍有阻断项'
  assert_contains systemd/prism-backup.timer 'OnCalendar=*-*-* 02:15:00'
  assert_contains systemd/prism-verify-backup.timer 'OnCalendar=Sun *-*-* 03:15:00'
  assert_contains systemd/prism-ops-check.timer 'OnUnitActiveSec=5m'
  assert_contains systemd/prism-cert-renew.timer 'OnCalendar=*-*-* 03:00:00'
  assert_contains systemd/install.sh 'prism-cert-renew.service'
  assert_contains systemd/install.sh 'prism-cert-renew.timer'
  assert_contains renew-cert.sh 'Nginx reload 和容器重启均失败'
  assert_not_contains renew-cert.sh '|| true'
  for template in systemd/*.timer; do
    assert_contains "$template" 'Persistent=true'
  done
  for template in systemd/*.service.in; do
    assert_contains "$template" 'NoNewPrivileges=true'
    assert_not_contains "$template" 'MYSQL_ROOT_PASSWORD'
  done

  mkdir -p "$output_dir"
  escaped_deploy_dir="$(printf '%s' "$PWD" | sed 's/[&|]/\\&/g')"
  for template in systemd/*.service.in; do
    output="$output_dir/$(basename "${template%.in}")"
    sed "s|@DEPLOY_DIR@|$escaped_deploy_dir|g" "$template" > "$output"
    assert_not_contains "$output" '@DEPLOY_DIR@'
    assert_contains "$output" "WorkingDirectory=$PWD"
  done
}

if [[ "${1:-}" == --failure-matrix-only ]]; then
  test_root="$(mktemp -d "${TMPDIR:-/tmp}/prism-failure-tests.XXXXXX")"
  trap cleanup_test_workspace EXIT
  printf 'test_artifacts=%s\n' "$test_root"
  source tests/deploy_failure_cases.sh
  run_deploy_failure_matrix "$test_root"
  exit 0
fi
if [[ "${1:-}" == --capacity-only ]]; then
  test_root="$(mktemp -d "${TMPDIR:-/tmp}/prism-capacity-tests.XXXXXX")"
  trap cleanup_test_workspace EXIT
  run_deploy_capacity_validation "$test_root"
  exit 0
fi
if [[ "${1:-}" == --release-case ]]; then
  run_release_binding_case "$2" "$3"
  exit 0
fi
if [[ "${1:-}" == --release-only ]]; then
  test_root="$(mktemp -d "${TMPDIR:-/tmp}/prism-release-tests.XXXXXX")"
  trap cleanup_test_workspace EXIT
  printf 'test_artifacts=%s\n' "$test_root"
  run_release_binding_tests "$test_root"
  exit 0
fi
if [[ "${1:-}" == --reader-only ]]; then
  run_checkpoint_reader_probe_tests
  exit 0
fi
if [[ "${1:-}" == --chat-authority-only ]]; then
  run_chat_authority_probe_tests
  exit 0
fi

test_root="$(mktemp -d "${TMPDIR:-/tmp}/prism-deploy-tests.XXXXXX")"
trap cleanup_test_workspace EXIT
fake_bin="$test_root/bin"
mkdir -p "$fake_bin"
write_fake_docker "$fake_bin/docker"
write_fake_curl "$fake_bin/curl"
write_fake_df "$fake_bin/df"
printf 'test_artifacts=%s\n' "$test_root"
run_deploy_capacity_validation "$test_root"
if [[ "${PRISM_FAKE_DOCKER_ONLY:-0}" == 1 ]]; then
  export PATH="$fake_bin:$PATH" FAKE_DOCKER_LOG="$test_root/docker.log"
  printf 'docker_mode=fake-only (Compose parser integration not exercised)\n'
fi

for script in \
  lib/common.sh backup.sh verify-backup.sh restore.sh deploy.sh rollback.sh \
  cleanup.sh ops-check.sh issue-cert.sh renew-cert.sh systemd/install.sh \
  sandbox/install.sh sandbox/pin-profiles.sh; do
  bash -n "$script"
done

./backup.sh --help >/dev/null
./verify-backup.sh --help >/dev/null
./restore.sh --help >/dev/null
./deploy.sh --help >/dev/null
./rollback.sh --help >/dev/null
./cleanup.sh --help >/dev/null
./ops-check.sh --help >/dev/null
./issue-cert.sh --help >/dev/null
./renew-cert.sh --help >/dev/null
./systemd/install.sh --help >/dev/null
systemd_preview="$(./systemd/install.sh --deploy-dir "$PWD" \
  --unit-dir "${TMPDIR:-/tmp}/prism-systemd-preview")"
printf '%s\n' "$systemd_preview" | grep -Fq 'DRY-RUN'
sandbox_preview="$(./sandbox/install.sh --deploy-dir "$PWD" \
  --unit-dir "${TMPDIR:-/tmp}/prism-sandbox-systemd-preview")"
printf '%s\n' "$sandbox_preview" | grep -Fq 'DRY-RUN'
printf '%s\n' "$sandbox_preview" | grep -Fq '未执行生产预检'
bash tests/test_backup_directory_config.sh

assert_contains backup.sh '--single-transaction'
assert_contains backup.sh 'sha256_file'
assert_contains docker-compose.yml "-e 'SELECT 1' >/dev/null"
assert_not_contains docker-compose.yml 'mysqladmin ping'
assert_contains lib/common.sh 'validate_database_credentials "$env_file"'
assert_contains lib/common.sh 'config --environment'
assert_contains lib/common.sh 'MYSQL_ROOT_PASSWORD 必须至少 32 个字符'
assert_contains backup.sh 'archive_stats_before="$(read_archive_stats)"'
assert_contains backup.sh 'archive_stats_after="$(read_archive_stats)"'
assert_contains backup.sh '隔离归档统计在备份期间发生变化'
assert_contains backup.sh '最后发布 .sql.gz 完成标志'
assert_contains verify-backup.sh 'prism_verify_'
assert_contains verify-backup.sh '备份缺少校验和文件'
assert_contains verify-backup.sh '备份缺少元数据文件'
assert_contains verify-backup.sh '024 及以上备份缺少隔离源码归档表'
assert_contains restore.sh 'RESTORE_PRODUCTION'
assert_contains restore.sh 'run_admin_alembic upgrade head'
assert_contains restore.sh 'trap on_restore_exit EXIT'
assert_contains restore.sh 'restore_database_file "$safety_backup"'
assert_contains restore.sh '恢复未完成'
for maintenance_script in \
  backup.sh verify-backup.sh restore.sh deploy.sh rollback.sh cleanup.sh; do
  assert_contains "$maintenance_script" 'maintenance_lock_path'
done
assert_not_contains backup.sh '.backup.lock'
assert_not_contains restore.sh '.restore.lock'
assert_contains deploy.sh '--revision'
assert_contains deploy.sh 'run_admin_alembic upgrade head'
assert_contains deploy.sh 'assert_alembic_at_head'
assert_contains deploy.sh 'APP_BUILD_TIME="$(date -u +%Y-%m-%dT%H:%M:%SZ)"'
assert_contains docker-compose.yml 'VITE_APP_BUILD_TIME: ${APP_BUILD_TIME:-unknown}'
assert_contains deploy.sh 'backup.sh --reason pre_deploy'
assert_contains deploy.sh 'smoke_backend'
assert_contains deploy.sh "smoke_https \"\$desired_backend\""
assert_contains deploy.sh "当前生产版本必须使用 all 发布"
assert_contains deploy.sh 'rollback.sh'
assert_not_contains deploy.sh 'reset --hard'
assert_not_contains deploy.sh 'docker image prune'
assert_contains rollback.sh 'ROLLBACK_APPLICATION'
assert_contains cleanup.sh '默认 dry-run'
assert_contains cleanup.sh 'run_mutation docker image prune'
assert_contains cleanup.sh 'run_mutation docker builder prune'
assert_contains cleanup.sh 'maintenance_lock_path'
assert_not_contains cleanup.sh 'docker system prune'
assert_not_contains cleanup.sh 'docker volume rm'
assert_not_contains cleanup.sh 'down -v'
assert_contains ops-check.sh '"schema_version": 1'
assert_contains ops-check.sh 'current_alembic_revision'
assert_contains ops-check.sh 'http_redirect_code'
assert_contains lib/common.sh 'container_id="$(service_container_id "$service")"'
assert_contains lib/common.sh 'compose ps --all --quiet --status exited "$service"'
assert_not_contains lib/common.sh 'compose ps -a -q "$service"'
assert_contains prism_ops_executor.py '_configured_certbot_conf_dir() / "live"'
assert_contains prism_ops_executor.py 'CERTBOT_CONF_DIR'
assert_contains RELEASE_CHECKLIST.md './deploy.sh all --revision <FULL_COMMIT_SHA>'
assert_not_contains RELEASE_CHECKLIST.md './deploy.sh backend --revision'
assert_contains deploy.sh '当前仅支持 all，前后端必须使用同一提交发布。'
assert_contains RELEASE_CHECKLIST.md './rollback.sh all --confirm ROLLBACK_APPLICATION'
assert_not_contains RELEASE_CHECKLIST.md '--target'
assert_contains docker-compose.yml "prism-backend:\${BACKEND_RELEASE:-local}"
assert_contains docker-compose.yml "prism-frontend:\${FRONTEND_RELEASE:-local}"
assert_contains docker-compose.yml 'expose:'
assert_contains lib/common.sh 'run_admin_alembic()'
assert_contains lib/common.sh "--network \"container:\$mysql_container\""
assert_contains lib/common.sh '-e DB_USER=root'
assert_not_contains lib/common.sh 'log_bin_trust_function_creators'
assert_contains docker-compose.yml 'CLAMAV_HOST: clamav'
assert_contains docker-compose.yml 'mem_limit: ${CLAMAV_MEM_LIMIT:-2200m}'
assert_contains docker-compose.yml "CLAMD_CONF_ConcurrentDatabaseReload: 'no'"
assert_contains docker-compose.yml 'BACKEND_RELEASE: ${BACKEND_RELEASE:-local}'
assert_contains docker-compose.yml 'FRONTEND_RELEASE: ${FRONTEND_RELEASE:-local}'
assert_not_contains docker-compose.yml '"3310:3310"'
assert_contains sandbox/docker-compose.build.yml 'PYTHON_BASE_IMAGE_DIGEST:?PYTHON_BASE_IMAGE_DIGEST must be the reviewed 64-hex digest'
assert_contains sandbox/docker-compose.build.yml 'NODE_BASE_IMAGE_DIGEST:?NODE_BASE_IMAGE_DIGEST must be the reviewed 64-hex digest'
assert_contains sandbox/docker-compose.build.yml 'JAVA_BASE_IMAGE_DIGEST:?JAVA_BASE_IMAGE_DIGEST must be the reviewed 64-hex digest'
assert_contains sandbox/docker-compose.build.yml 'GO_BASE_IMAGE_DIGEST:?GO_BASE_IMAGE_DIGEST must be the reviewed 64-hex digest'
assert_contains sandbox/docker-compose.build.yml 'PHP_BASE_IMAGE_DIGEST:?PHP_BASE_IMAGE_DIGEST must be the reviewed 64-hex digest'
for dockerfile in \
  sandbox/Dockerfile.python sandbox/Dockerfile.node sandbox/Dockerfile.java \
  sandbox/Dockerfile.go sandbox/Dockerfile.php; do
  [[ "$(sed -n '1p' "$dockerfile")" == 'ARG BASE_IMAGE' ]] || {
    printf 'Dockerfile 未禁用 BASE_IMAGE 默认值: %s\n' "$dockerfile" >&2
    exit 1
  }
  assert_not_contains "$dockerfile" 'ARG BASE_IMAGE='
  assert_contains "$dockerfile" "image_digest=\"\${BASE_IMAGE##*@sha256:}\""
  assert_contains "$dockerfile" "[ \"\${#image_digest}\" -eq 64 ]"
  assert_contains "$dockerfile" '*[!0-9a-f]*) exit 1'
done
assert_contains sandbox/install.sh 'systemd-analyze verify'
assert_contains sandbox/install.sh 'service 模板必须由 root 拥有且权限只能为 0444 或 0644'
assert_contains sandbox/install.sh '必须禁用 BASE_IMAGE 默认值并校验 name@sha256 摘要'
assert_contains sandbox/install.sh 'systemd 单元启动失败，已回滚旧单元'
assert_contains sandbox/install.sh '沙箱执行器 UDS Bearer health 或 browser_blackbox 未达到 ready，已回滚旧单元'
assert_contains sandbox/install.sh 'SANDBOX_ALLOW_RUNC_LOCAL_DEVELOPMENT'
assert_contains sandbox/install.sh 'SANDBOX_DEFAULT_TTL_SECONDS'
assert_contains sandbox/install.sh '主 deploy/.env 的 SANDBOX_ENABLED 必须为 true'
assert_contains sandbox/install.sh '主 deploy/.env 与 sandbox/.env 的 UDS 路径不一致'
assert_contains sandbox/install.sh '沙箱执行器脚本无法通过 Python 编译检查'
assert_contains sandbox/install.sh 'PLAYWRIGHT_IMAGE 必须以同一不可变摘要固定'
assert_contains sandbox/install.sh 'Playwright 固定代理脚本无法通过 Python 编译检查'
assert_contains sandbox/install.sh 'result.get("browser_blackbox", {}).get("ready")'
assert_contains sandbox/install.sh "--config \"\$health_config\""
assert_not_contains sandbox/install.sh "-H \"Authorization: Bearer \$sandbox_token\""
assert_contains sandbox/install.sh 'UDS Bearer health 或 browser_blackbox 未达到 ready'
assert_contains sandbox/README.md '/opt/prism/runner.sh proxy'
assert_contains sandbox/README.md 'chown root:root deploy/prism-sandbox-executor.service'
assert_not_contains sandbox/README.md 'docker exec curl'
assert_contains sandbox/pin-profiles.sh 'dry-run：未写入 profiles.json'
assert_contains sandbox/pin-profiles.sh 'os.replace(temporary, profiles_path)'
assert_contains sandbox/worker-gateway.nginx.conf.example 'ssl_protocols TLSv1.2 TLSv1.3;'
assert_contains sandbox/worker-gateway.nginx.conf.example 'server unix:/var/lib/prism-sandbox/agent.sock;'
assert_contains sandbox/worker-gateway.nginx.conf.example "proxy_set_header Authorization \$http_authorization;"
# 沙箱 socket 直接落在持久 StateDirectory,执行器 unlink+重建同一路径,
# 挂载点跟随文件路径,执行器重启后容器内 socket 引用依然有效;容器内路径
# 与宿主一致(/var/lib/prism-sandbox)。
assert_not_contains docker-compose.yml '/run/prism-sandbox:/run/prism-sandbox'
assert_contains docker-compose.yml '/var/lib/prism-sandbox:/var/lib/prism-sandbox:ro'
assert_contains docker-compose.yml 'SANDBOX_EXECUTOR_SOCKET: /var/lib/prism-sandbox/agent.sock'
assert_contains prism-sandbox-executor.service 'StateDirectoryMode=0770'
assert_contains prism-sandbox-executor.service 'Environment=SANDBOX_EXECUTOR_SOCKET=/var/lib/prism-sandbox/agent.sock'
assert_not_contains prism-sandbox-executor.service 'ExecStartPost='
assert_contains sandbox/install.sh 'install -d -m 0770 -o prism-sandbox -g prism-sandbox /var/lib/prism-sandbox'
assert_contains sandbox/install.sh 'install -d -m 0770 -o prism-sandbox -g prism-sandbox /var/lib/prism-sandbox'
assert_contains ../backend/Dockerfile 'install -d -o 10001 -g 991 -m 0750 /app/logs'
assert_contains ../backend/Dockerfile '"--workers", "1"'
assert_contains ../backend/Dockerfile.runtime 'ARG RUNTIME_BASE'
assert_contains ../backend/Dockerfile.runtime '"--workers", "1"'
assert_contains ../backend/Dockerfile.runtime 'find /app -mindepth 1 -maxdepth 1'
assert_contains ../backend/Dockerfile.runtime 'COPY --chown=10001:991 . /app'
assert_contains ../frontend/nginx.conf.template "return 308 https://\$host\$request_uri;"
assert_contains ../frontend/nginx.conf.template 'location = /openapi.json'
assert_contains ../frontend/nginx.conf.template 'location = /metrics'
assert_contains ../frontend/nginx.conf.template 'location = /readyz'
assert_contains ../frontend/nginx.conf.template 'proxy_pass http://backend:8000/readyz;'
assert_contains ../frontend/nginx.conf.template 'proxy_cache off;'
assert_contains ../frontend/nginx.conf.template 'proxy_intercept_errors off;'
assert_not_contains ../frontend/nginx.conf.template 'proxy_intercept_errors on;'
assert_not_contains ../frontend/nginx.conf.template 'error_page 404 405 = /index.html;'
assert_contains ../frontend/nginx.conf.template 'error_page 413 = @json_request_too_large;'
assert_contains ../frontend/nginx.conf.template 'error_page 502 503 504 = @json_api_unavailable;'
assert_contains ../frontend/nginx.conf.template 'location @json_api_unavailable {'
assert_contains ../frontend/nginx.conf.template 'return 503 '\''{"code":50300,"message":"服务暂不可用，请稍后重试"'
assert_contains ../frontend/nginx.conf.template 'error_page 400 401 403 404 405 408 429 500 502 503 504 = /index.html;'
python3 - <<'PY'
from pathlib import Path

template = Path("../frontend/nginx.conf.template").read_text(encoding="utf-8")
api_locations = (
    "location = /healthz {",
    "location = /readyz {",
    "location /api/ws/ {",
    "location ~ ^/api/(code-files/upload|projects/[1-9][0-9]*/audit-source-archive)$ {",
    "location = /api/me/avatar/image {",
    "location = /api/code-files/upload-folder {",
    "location /api/ {",
    "location /v1/ {",
)
for marker in api_locations:
    assert marker in template, f"missing API location: {marker}"
    body = template.split(marker, 1)[1].split("\n    }", 1)[0]
    assert "proxy_intercept_errors off;" in body, marker
    assert "error_page 413 = @json_request_too_large;" in body, marker
    assert "error_page 502 503 504 = @json_api_unavailable;" in body, marker

assert "error_page 400 401 403 404 405 408 429 500 502 503 504 = /index.html;" in template
assert "location / {" in template and "try_files $uri $uri/ /index.html;" in template
PY
assert_not_contains ../frontend/nginx.conf.template 'location = /readyz { return 404; }'
assert_contains ../frontend/nginx.conf 'server_tokens off;'
assert_contains ../frontend/nginx.conf.template 'server_tokens off;'
assert_not_contains ../frontend/nginx.conf.template 'Content-Security-Policy-Report-Only'
assert_contains ../frontend/nginx.conf.template "script-src 'self'; script-src-attr 'none';"
assert_contains ../frontend/nginx.conf.template 'connect-src '\''self'\'' wss://${APP_DOMAIN} wss://${APP_DOMAIN_ALIASES};'
assert_not_contains ../frontend/nginx.conf.template 'connect-src '\''self'\'' wss://$host;'
assert_not_contains ../frontend/nginx.conf.template "connect-src 'self' wss:;"
assert_contains ../frontend/index.html '<script defer src="/load-fonts.js"></script>'
assert_not_contains ../frontend/index.html 'onload='
assert_contains ../frontend/public/load-fonts.js "fontStylesheet.rel = 'stylesheet'"
assert_contains ../frontend/Dockerfile.runtime 'COPY nginx.conf.template /etc/nginx/templates/default.conf.template'
assert_contains lib/common.sh '"https://$domain/readyz"'
assert_contains lib/common.sh '{\"status\":\"ready\",\"release\":\"$expected_release\"}'
assert_contains lib/common.sh '-e MALWARE_SCAN_FAIL_CLOSED=true'
assert_contains deploy.sh 'release_image_exists prism-frontend "$current_frontend"'
# 发布成功路径必须自动校准默认 Compose 环境,消除 ops-check 漂移告警窗口。
assert_contains deploy.sh 'calibrate_default_env_file "$target_sha" "$desired_backend" "$desired_frontend" "$app_version"'
assert_contains lib/common.sh 'calibrate_default_env_file() {'
assert_contains docker-compose.yml '--general-log=0'
assert_contains docker-compose.yml '${CERTBOT_CONF_DIR:-./certbot/conf}:/etc/letsencrypt:ro'
assert_contains docker-compose.yml '${CERTBOT_WEBROOT_DIR:-./certbot/www}:/var/www/certbot:ro'
assert_not_contains docker-compose.yml '--general-log=1'

DEPLOY_ENV_FILE=.env.example \
  docker compose --env-file .env.example config --quiet

digest_placeholder='0000000000000000000000000000000000000000000000000000000000000000'
PYTHON_BASE_IMAGE='python:3.11-slim' PYTHON_BASE_IMAGE_DIGEST="$digest_placeholder" \
  NODE_BASE_IMAGE='node:20-bookworm-slim' NODE_BASE_IMAGE_DIGEST="$digest_placeholder" \
  JAVA_BASE_IMAGE='eclipse-temurin:17-jdk-jammy' JAVA_BASE_IMAGE_DIGEST="$digest_placeholder" \
  GO_BASE_IMAGE='golang:1.23-bookworm' GO_BASE_IMAGE_DIGEST="$digest_placeholder" \
  PHP_BASE_IMAGE='php:8.3-cli-bookworm' PHP_BASE_IMAGE_DIGEST="$digest_placeholder" \
  docker compose -f sandbox/docker-compose.build.yml config --quiet

run_database_credential_validation "$test_root"
run_app_version_validation
run_compose_environment_missing_file_locale "$test_root"
run_frontend_tls_asset_validation "$test_root"
run_checkpoint_reader_probe_tests
run_chat_authority_probe_tests
run_chat_authority_schema_compatibility_tests
run_release_binding_tests "$test_root"
run_deploy_test_stage backup_archive_drift run_backup_archive_drift_simulation "$fake_bin" "$test_root"
run_deploy_test_stage verify_backup_guards run_verify_backup_guard_simulation "$fake_bin" "$test_root"
run_deploy_test_stage restore_failure_recovery run_restore_failure_simulation "$test_root"
run_deploy_test_stage deploy_failure_rollback run_deploy_failure_rollback_simulation "$test_root"
source tests/deploy_failure_cases.sh
run_deploy_test_stage deploy_failure_injection_matrix run_deploy_failure_matrix "$test_root"
run_ops_check_simulation "$fake_bin" "$test_root"
run_cleanup_simulation "$fake_bin" "$test_root"
run_sandbox_pin_simulation "$fake_bin" "$test_root"
verify_systemd_templates "$test_root/rendered-units"

printf 'deploy shell and operations tests: PASS\n'
