#!/usr/bin/env bash
# 完整原生客户端 macOS DMG：本机临时签名，直接产出网页可下载制品。
# 不依赖 App Store；正式对外分发时改用 build-macos-signed.sh。
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$ROOT/../.." && pwd)"
cd "$ROOT"

if [[ -f "$HOME/.cargo/env" ]]; then
  # shellcheck disable=SC1091
  source "$HOME/.cargo/env"
fi

VERSION="$(sed -n 's/^version = "\(.*\)"/\1/p' src-tauri/Cargo.toml | head -1)"
ARCH="$(uname -m)"
case "$ARCH" in
  arm64) DMG_ARCH="aarch64" ;;
  x86_64) DMG_ARCH="x64" ;;
  *) DMG_ARCH="$ARCH" ;;
esac

# 固定 CLI 2.12.x，避免每次构建拉最新 2.x 导致产物漂移。
./check-native.sh
npx --yes @tauri-apps/cli@2.12.6 build --bundles app,dmg

APP_PATH="src-tauri/target/release/bundle/macos/Prism.app"
DMG_PATH="$(find src-tauri/target/release/bundle/dmg -maxdepth 1 -name '*.dmg' | head -1)"
if [[ -z "$DMG_PATH" || ! -d "$APP_PATH" ]]; then
  printf '构建产物缺失：%s / %s\n' "$APP_PATH" "$DMG_PATH" >&2
  exit 1
fi

codesign --verify --deep --strict "$APP_PATH"

DEST="$REPO_ROOT/frontend/public/downloads"
mkdir -p "$DEST"
DMG_NAME="Prism-${VERSION}-macOS-${ARCH}.dmg"
cp -f "$DMG_PATH" "$DEST/$DMG_NAME"

SHA256="$(shasum -a 256 "$DEST/$DMG_NAME" | awk '{print $1}')"
SIZE="$(stat -f%z "$DEST/$DMG_NAME")"
python3 - "$DEST/latest-macos.json" "$VERSION" "$ARCH" "$DMG_NAME" "$SHA256" "$SIZE" <<'PY'
import json, sys
from datetime import datetime, timezone
path, version, arch, dmg, sha, size = sys.argv[1:]
payload = {
    "product": "Prism",
    "version": version,
    "platform": "macos",
    "arch": arch,
    "minimum_system_version": "11.0",
    "download_url": f"/downloads/{dmg}",
    "sha256": sha,
    "size": int(size),
    "channel": "direct-download",
    "notarized": False,
    "signed": "adhoc",
    "published_at": datetime.now(timezone.utc).isoformat(),
}
with open(path, "w", encoding="utf-8") as stream:
    json.dump(payload, stream, ensure_ascii=False, indent=2)
    stream.write("\n")
PY

printf 'DMG: %s\nSHA256: %s\n' "$DEST/$DMG_NAME" "$SHA256"
