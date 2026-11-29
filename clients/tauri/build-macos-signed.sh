#!/usr/bin/env bash
# 对外分发：Developer ID 签名 + Apple 公证 + stapler，不上架 App Store。
# 必填环境变量：
#   APPLE_SIGNING_IDENTITY  Developer ID Application: ... (TEAMID)
#   APPLE_ID                 Apple ID
#   APPLE_TEAM_ID            Team ID
#   APPLE_APP_PASSWORD       App-Specific Password（仅用于写入钥匙串，不进入命令行）
#   NOTARY_PROFILE           钥匙串 profile 名，默认 prism-notary
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
REPO_ROOT="$(cd "$ROOT/../.." && pwd)"
cd "$ROOT"

if [[ -f "$HOME/.cargo/env" ]]; then
  # shellcheck disable=SC1091
  source "$HOME/.cargo/env"
fi

: "${APPLE_SIGNING_IDENTITY:?请设置 APPLE_SIGNING_IDENTITY}"
: "${APPLE_ID:?请设置 APPLE_ID}"
: "${APPLE_TEAM_ID:?请设置 APPLE_TEAM_ID}"
: "${APPLE_APP_PASSWORD:?请设置 APPLE_APP_PASSWORD}"

export APPLE_SIGNING_IDENTITY
NOTARY_PROFILE="${NOTARY_PROFILE:-prism-notary}"

# 公证密码写入钥匙串 profile，后续 submit 只引用 profile，不出现在进程参数里。
xcrun notarytool store-credentials "$NOTARY_PROFILE" \
  --apple-id "$APPLE_ID" --team-id "$APPLE_TEAM_ID" --password "$APPLE_APP_PASSWORD" >/dev/null

VERSION="$(sed -n 's/^version = "\(.*\)"/\1/p' src-tauri/Cargo.toml | head -1)"
ARCH="$(uname -m)"

npx --yes @tauri-apps/cli@2.12.6 build --bundles app

APP_PATH="src-tauri/target/release/bundle/macos/Prism.app"
codesign --force --deep --options runtime --timestamp --sign "$APPLE_SIGNING_IDENTITY" "$APP_PATH"
codesign --verify --deep --strict --verbose=2 "$APP_PATH"

ditto -c -k --keepParent "$APP_PATH" Prism-notarize.zip
xcrun notarytool submit Prism-notarize.zip --keychain-profile "$NOTARY_PROFILE" --wait
xcrun stapler staple "$APP_PATH"
rm -f Prism-notarize.zip

STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT
ditto "$APP_PATH" "$STAGE/Prism.app"
ln -s /Applications "$STAGE/Applications"
DMG_PATH="$STAGE/Prism-${VERSION}-macOS-${ARCH}.dmg"
hdiutil create -volname "Prism" -srcfolder "$STAGE" -ov -format UDZO "$DMG_PATH"
xcrun notarytool submit "$DMG_PATH" --keychain-profile "$NOTARY_PROFILE" --wait
xcrun stapler staple "$DMG_PATH"

DEST="$REPO_ROOT/frontend/public/downloads"
mkdir -p "$DEST"
cp -f "$DMG_PATH" "$DEST/Prism-${VERSION}-macOS-${ARCH}.dmg"
SHA256="$(shasum -a 256 "$DEST/Prism-${VERSION}-macOS-${ARCH}.dmg" | awk '{print $1}')"
printf '已签名并公证：%s\nSHA256: %s\n' "$DEST/Prism-${VERSION}-macOS-${ARCH}.dmg" "$SHA256"
