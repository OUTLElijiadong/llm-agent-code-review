#!/usr/bin/env bash
set -euo pipefail

if [[ $# != 1 ]]; then
    printf '用法：%s <构建输出目录>\n' "$0" >&2
    exit 2
fi

source_dir=$(cd -- "$(dirname -- "$0")" && pwd)
icon_dir=$(cd -- "$source_dir/../../frontend/public/icons" && pwd)
mkdir -p -- "$1"
output_dir=$(cd -- "$1" && pwd)
if [[ "$output_dir/" == "$source_dir/"* ]]; then
    printf '请指定源码目录之外的构建输出目录\n' >&2
    exit 2
fi

mkdir -p -- "$output_dir/cargo"

builder=prism-tauri-builder:debian12-amd64
docker build --platform linux/amd64 --tag "$builder" \
    --build-arg "DEBIAN_ARCHIVE_HOST=${PRISM_DEBIAN_ARCHIVE_HOST:-deb.debian.org}" \
    - < "$source_dir/Dockerfile.linux"
docker run --rm --platform linux/amd64 --cpus 2 --memory 6g \
    --user "$(id -u):$(id -g)" --env HOME=/tmp --env CARGO_HOME=/tmp \
    --env CARGO_TARGET_DIR=/out/target \
    --mount "type=bind,src=$source_dir/src-tauri,dst=/input,readonly" \
    --mount "type=bind,src=$icon_dir/prism-512.png,dst=/icon.png,readonly" \
    --mount "type=bind,src=$output_dir,dst=/out" \
    --mount "type=bind,src=$output_dir/cargo,dst=/tmp/registry" \
    "$builder" bash -euc '
        cd "$(mktemp -d /tmp/prism-source.XXXXXX)"
        mkdir -p src-tauri/icons
        cp -R /input/src src-tauri/
        cp /input/Cargo.toml /input/Cargo.lock /input/tauri.conf.json /input/build.rs src-tauri/
        cp /icon.png src-tauri/icons/icon.png
        cargo test --manifest-path src-tauri/Cargo.toml --release --locked --features custom-protocol
        tauri build --bundles deb -- --locked
        shopt -s nullglob
        packages=(/out/target/release/bundle/deb/*.deb)
        if (( ${#packages[@]} != 1 )); then
            echo "构建输出中应有且只有一个 deb 软件包" >&2
            exit 1
        fi
        package=${packages[0]}
        [[ $(dpkg-deb -f "$package" Architecture) == amd64 ]]
        install -m 644 -- "$package" /out/
        cd /out
        sha256sum -- "${package##*/}" > SHA256SUMS
    '
