#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
    printf '用法：%s --check | <新的构建输出目录>\n' "$0" >&2
    exit 2
fi

source_dir=$(cd -- "$(dirname -- "$0")" && pwd -P)
project_dir=$(cd -- "$source_dir/../.." && pwd -P)
builder=${PRISM_WINDOWS_BUILDER_IMAGE:-prism-tauri-builder:debian12-amd64}
docker_args=(
    --rm --pull never --network none --platform linux/amd64
    --cpus 2 --memory 6g --user "$(id -u):$(id -g)"
    --env CARGO_NET_OFFLINE=true
    --mount "type=bind,src=$source_dir/src-tauri,dst=/input,readonly"
    --mount "type=bind,src=$source_dir/workspace,dst=/workspace,readonly"
)

if [[ "$1" == --check ]]; then
    mode=check
elif [[ "$1" == -* || -z "$1" ]]; then
    printf '请传入 --check 或新的构建输出目录。\n' >&2
    exit 2
else
    mode=build
    output_dir=$(realpath -m -- "$1")
    if [[ "$output_dir/" == "$project_dir/"* ]]; then
        printf '构建输出须位于项目目录之外。\n' >&2
        exit 2
    fi
    if [[ -e "$output_dir" ]]; then
        printf '构建输出目录已存在。\n' >&2
        exit 2
    fi
    staging_dir=$(mktemp -d -- "$(dirname -- "$output_dir")/.prism-windows.XXXXXX")
    trap 'find "$staging_dir" -mindepth 1 -maxdepth 1 -type f -delete && rmdir -- "$staging_dir"' EXIT
    docker_args+=(--mount "type=bind,src=$staging_dir,dst=/out")
fi

docker run -i "${docker_args[@]}" --entrypoint bash "$builder" -s -- "$mode" <<'EOF_CONTAINER'
set -euo pipefail

target=x86_64-pc-windows-msvc
export XWIN_CACHE_DIR="${XWIN_CACHE_DIR:-/opt/prism-windows/xwin}"
export XDG_CACHE_HOME="${XDG_CACHE_HOME:-/opt/prism-windows/cache}"
export XWIN_ARCH=x86_64 XWIN_CROSS_COMPILER=clang-cl

missing=()
if [[ ! -s /input/assets/prism-windows.ico ]]; then
    missing+=("Prism Windows 图标")
fi
for tool in cargo rustup tauri cargo-xwin clang-cl llvm-rc llvm-lib llvm-readobj lld-link makensis; do
    if ! command -v "$tool" >/dev/null; then
        missing+=("$tool")
    fi
done
if command -v rustup >/dev/null && ! rustup target list --installed | grep -Fxq "$target"; then
    missing+=("Rust 目标 $target")
fi
if command -v tauri >/dev/null && [[ $(tauri --version) != 'tauri-cli 2.12.6' ]]; then
    missing+=("Tauri CLI 2.12.6")
fi

if [[ -d "$XWIN_CACHE_DIR" ]]; then
    for required in sdk/include/um/windows.h sdk/lib/um/x86_64/kernel32.lib sdk/lib/ucrt/x86_64/ucrt.lib crt/lib/x86_64/vcruntime.lib; do
        if [[ -z $(find "$XWIN_CACHE_DIR" -xtype f -readable -ipath "*/$required" -print -quit) ]]; then
            missing+=("MSVC SDK 或 CRT 缓存 $required")
        fi
    done
else
    missing+=("MSVC SDK 与 CRT 缓存 $XWIN_CACHE_DIR")
fi

# Tauri CLI 2.12.6 validates this exact public plugin before bundling.
plugin="$XDG_CACHE_HOME/tauri/NSIS/Plugins/x86-unicode/additional/nsis_tauri_utils.dll"
if [[ ! -r "$plugin" ]] || ! printf '75197fee3c6a814fe035788d1c34ead39349b860  %s\n' "$plugin" | sha1sum --check --status; then
    missing+=("Tauri NSIS 0.5.3 插件缓存 $plugin")
fi
nsis_path=${NSIS_PATH:-/usr/share/nsis}
for required in Stubs/lzma_solid-x86-unicode Include/MUI2.nsh Plugins/x86-unicode/{System,NSISdl,nsDialogs,StartMenu}.dll; do
    if [[ ! -r "$nsis_path/$required" ]]; then
        missing+=("NSIS Unicode 文件 $required")
    fi
done
if (( ${#missing[@]} > 0 )); then
    printf 'Windows x64 构建预检缺少 %s\n' "${missing[@]}" >&2
    exit 1
fi

cd "$(mktemp -d /tmp/prism-windows.XXXXXX)"
mkdir src-tauri
cp -R /input/src /input/assets src-tauri/
cp -R /workspace ./workspace
cp /input/Cargo.toml /input/Cargo.lock /input/build.rs /input/tauri.conf.json /input/tauri.windows.conf.json src-tauri/
export CARGO_TARGET_DIR="$PWD/target"
cargo metadata --manifest-path src-tauri/Cargo.toml --format-version 1 --locked --offline --filter-platform "$target" >/dev/null

if [[ "$1" == check ]]; then
    printf 'Windows x64 工具链、图标及依赖缓存预检通过。\n'
    exit
fi

tauri build --bundles nsis --runner cargo-xwin --target "$target" -- --locked --offline

pe_executable_header() {
    local header
    header=$(llvm-readobj --file-headers "$1")
    if [[ "$header" != *"ImageOptionalHeader {"* || "$header" != *"IMAGE_FILE_EXECUTABLE_IMAGE"* || "$header" == *"IMAGE_FILE_DLL"* ]]; then
        printf '构建输出不是 Windows PE 可执行程序 %s\n' "$(basename -- "$1")" >&2
        return 1
    fi
    printf '%s\n' "$header"
}

release_dir="$CARGO_TARGET_DIR/$target/release"
pe_executable_header "$release_dir/prism-client.exe" | grep -F 'IMAGE_FILE_MACHINE_AMD64' >/dev/null
shopt -s nullglob
packages=("$release_dir"/bundle/nsis/*_x64-setup.exe)
if (( ${#packages[@]} != 1 )); then
    printf '构建输出中应有且只有一个 Windows x64 NSIS 安装包。\n' >&2
    exit 1
fi
package="${packages[0]}"
pe_executable_header "$package" >/dev/null
(cd -- "$(dirname -- "$package")" && sha256sum -- "${package##*/}") > SHA256SUMS
install -m 0644 -- "$package" SHA256SUMS /out/
(cd /out && sha256sum --check SHA256SUMS)
EOF_CONTAINER

if [[ "$mode" == build ]]; then
    mv --no-clobber --no-target-directory -- "$staging_dir" "$output_dir"
    if [[ -d "$staging_dir" ]]; then
        printf '构建输出目录已被使用。\n' >&2
        exit 1
    fi
    trap - EXIT
    printf 'Windows x64 安装包已写入 %s\n' "$output_dir"
fi
