#!/bin/sh
# Builds brick_app.wasm, the device's app engine for the bot server's try, from the engine's own sources.
#
#   WASI_SDK=<wasi-sdk 25> ./build.sh <engine folder: brick_app.c, brick_app.h and lua/>
#
# The sources are the device builder's and are not copied here; SOURCES.sha256 says which ones the module was built from.
set -eu
engine=${1:?engine folder}
here=$(cd "$(dirname "$0")" && pwd)
"${WASI_SDK:?path to wasi-sdk}/bin/clang" --target=wasm32-wasip1 -mexec-model=reactor -Os -std=gnu11 \
    -mllvm -wasm-enable-sjlj -D_WASI_EMULATED_SIGNAL -DLUAI_MAXCCALLS=40 -I"$engine" -I"$engine/lua" \
    "$here/try.c" "$engine/brick_app.c" "$engine"/lua/*.c -lsetjmp -lwasi-emulated-signal -lm \
    -z stack-size=65536 -Wl,--max-memory=16777216 -Wl,--strip-all -o "$here/brick_app.wasm"
(cd "$engine" && sha256sum brick_app.c brick_app.h lua/*.[ch]) > "$here/SOURCES.sha256"
