#!/usr/bin/env bash
set -euo pipefail

# Tauri 2.11.2 writes its cached AppRun as 0770. linuxdeploy preserves that
# mode on AppRun.wrapped, which is owned by root in the final SquashFS.
export XDG_CACHE_HOME="$PWD/src-tauri/target/appimage-cache"
tools="$XDG_CACHE_HOME/tauri"
launcher="$tools/AppRun-x86_64"
digest=f30140a43a0a59e46db21bdefdf749b9e9f2c6946e92afabbacf98b8ae73fb4f

mkdir -p "$tools"
if [[ ! -f "$launcher" ]]; then
  tmp="$(mktemp "$tools/AppRun.XXXXXXXX")"
  trap 'rm -f -- "$tmp"' EXIT
  curl --fail --silent --show-error --location --retry 3 \
    https://github.com/tauri-apps/binary-releases/releases/download/apprun-old/AppRun-x86_64 \
    --output "$tmp"
  echo "$digest  $tmp" | sha256sum --check
  mv -T -- "$tmp" "$launcher"
  trap - EXIT
fi

echo "$digest  $launcher" | sha256sum --check
chmod 0755 "$launcher"
exec "$@"
