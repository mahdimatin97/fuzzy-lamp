#!/usr/bin/env bash
# Downloads the WASI SDK (clang + libc++ for wasm32) into ./.toolchain.
# Used to compile the C++ audio engine (engine/) to WebAssembly.
set -euo pipefail
VERSION_MAJOR=25
VERSION="${VERSION_MAJOR}.0"
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
DEST="$ROOT/.toolchain"
case "$(uname -s)-$(uname -m)" in
  Linux-x86_64)  PLAT=x86_64-linux ;;
  Linux-aarch64) PLAT=arm64-linux ;;
  Darwin-arm64)  PLAT=arm64-macos ;;
  Darwin-x86_64) PLAT=x86_64-macos ;;
  *) echo "Unsupported platform $(uname -s)-$(uname -m); install wasi-sdk manually and set WASI_SDK_PATH" >&2; exit 1 ;;
esac
NAME="wasi-sdk-${VERSION}-${PLAT}"
if [ -x "$DEST/$NAME/bin/clang++" ]; then echo "$DEST/$NAME"; exit 0; fi
mkdir -p "$DEST"
URL="https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-${VERSION_MAJOR}/${NAME}.tar.gz"
echo "Downloading $URL" >&2
curl -fsSL "$URL" | tar xz -C "$DEST"
echo "$DEST/$NAME"
