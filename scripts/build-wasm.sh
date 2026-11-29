#!/usr/bin/env bash
# Compiles the C++ engine (engine/src) to WebAssembly for the AudioWorklet host.
# Output: app/public/engine/hdj-engine.wasm (committed, so the app runs without a C++ toolchain).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
SDK="${WASI_SDK_PATH:-}"
if [ -z "$SDK" ]; then SDK="$("$ROOT/scripts/fetch-wasi-sdk.sh" | tail -n1)"; fi
CXX="$SDK/bin/clang++"
OUT="$ROOT/app/public/engine"
mkdir -p "$OUT"

# Every hdj_* function declared in the C API header is exported.
EXPORTS=$(grep -oE '\bhdj_[a-z_]+\(' "$ROOT/engine/include/hdj/hdj_api.h" | tr -d '(' | sort -u | sed 's/^/-Wl,--export=/' | tr '\n' ' ')

"$CXX" --target=wasm32-wasip1 -std=c++17 -O3 -flto -msimd128 -ffast-math \
  -fno-exceptions -fno-rtti -DNDEBUG \
  -I "$ROOT/engine/include" -I "$ROOT/engine/third_party" \
  -mexec-model=reactor \
  -Wl,--strip-all -Wl,--max-memory=4294967296 -Wl,--initial-memory=33554432 \
  $EXPORTS \
  "$ROOT"/engine/src/*.cpp \
  -o "$OUT/hdj-engine.wasm"

ls -l "$OUT/hdj-engine.wasm"
