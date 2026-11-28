#!/usr/bin/env bash
set -euo pipefail

sandbox_dir=$(cd -- "$(dirname -- "$0")" && pwd)
asset="$sandbox_dir/../src-tauri/assets/local-review.wasm"

case "${1:-}" in
  ""|--check) ;;
  *) printf '用法：%s [--check]\n' "$0" >&2; exit 2 ;;
esac

cargo build --manifest-path "$sandbox_dir/Cargo.toml" --locked --release \
    --target wasm32-unknown-unknown --target-dir "$sandbox_dir/target"
compiled="$sandbox_dir/target/wasm32-unknown-unknown/release/prism_local_rule_sandbox.wasm"
if [[ "${1:-}" == --check ]]; then
    cmp "$compiled" "$asset"
else
    install -m 644 -- "$compiled" "$asset"
fi
