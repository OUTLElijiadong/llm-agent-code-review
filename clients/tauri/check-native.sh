#!/usr/bin/env bash
# 原生客户端本地质量门：命令授权契约、Rust 测试、Clippy，可选 cargo audit。
set -euo pipefail
ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
if [[ -f "$HOME/.cargo/env" ]]; then
  # shellcheck disable=SC1091
  source "$HOME/.cargo/env"
fi
python3 scripts/check-native-contract.py
if command -v node >/dev/null 2>&1; then
  node --test scripts/*.test.cjs
elif [[ -n "${CI:-}" ]]; then
  printf 'CI 环境缺少 node，无法运行 JS 测试\n' >&2
  exit 1
else
  printf '跳过 JS 测试：未安装 node\n' >&2
fi
cargo test --manifest-path src-tauri/Cargo.toml --locked --features custom-protocol
if cargo clippy --version >/dev/null 2>&1; then
  # 现有代码仍有一批历史 clippy 警告；先作为可见告警，不阻断本地发布。
  cargo clippy --manifest-path src-tauri/Cargo.toml --locked --all-targets --features custom-protocol
else
  printf '跳过 clippy：未安装 cargo-clippy\n' >&2
fi
if cargo audit --version >/dev/null 2>&1; then
  cargo audit --file src-tauri/Cargo.lock
else
  printf '跳过 cargo audit：未安装 cargo-audit（可运行 cargo install cargo-audit）\n' >&2
fi
