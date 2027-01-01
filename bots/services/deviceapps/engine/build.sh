#!/bin/sh
# Builds brick_app.wasm, the device's app engine and painter for the bot server's try, from the device's own sources.
#
#   WASI_SDK=<wasi-sdk 25> ./build.sh <device source tree: engine/ and main/core/>
#
# The sources are the device builder's and are not copied here; SOURCES.sha256 says which ones the module was built from.
# Apps' numbers are 32-bit, as on the device: engine/lua/luaconf.h has LUA_32BITS set.
set -eu
tree=${1:?device source tree}
here=$(cd "$(dirname "$0")" && pwd)
engine="$tree/engine"
core="$tree/main/core"
grep -q '^#define LUA_32BITS[[:space:]]*1' "$engine/lua/luaconf.h" || { echo "this Lua is not built with 32-bit numbers" >&2; exit 1; }
"${WASI_SDK:?path to wasi-sdk}/bin/clang" --target=wasm32-wasip1 -mexec-model=reactor -Os -std=gnu11 \
    -mllvm -wasm-enable-sjlj -D_WASI_EMULATED_SIGNAL -DLUAI_MAXCCALLS=40 -I"$engine" -I"$engine/lua" -I"$core" \
    "$here/try.c" "$engine/brick_app.c" "$engine/brick_paint.c" "$engine/brick_words.c" "$core/talktext.c" "$engine"/lua/*.c \
    -lsetjmp -lwasi-emulated-signal -lm -z stack-size=65536 -Wl,--max-memory=16777216 -Wl,--strip-all -o "$here/brick_app.wasm"
(cd "$tree" && sha256sum engine/brick_*.[ch] engine/made_font.h engine/lua/*.[ch] main/core/talktext.[ch] main/core/talk_font.h \
    main/core/brick_art.h main/core/render_int.h) > "$here/SOURCES.sha256"
