#!/bin/bash
# Compile Polez detect/sanitize to WASM for the Strip metadata tab.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export PATH="${HOME}/.cargo/bin:/opt/homebrew/opt/rustup/bin:${PATH}"

if command -v rustup >/dev/null 2>&1; then
  rustup target add wasm32-unknown-unknown >/dev/null
fi

WASM_BINDGEN="$(command -v wasm-bindgen || true)"
if [[ -z "$WASM_BINDGEN" ]]; then
  echo "wasm-bindgen is required (expected 0.2.130)." >&2
  exit 1
fi

cd "$ROOT/vendor/polez-wasm"
cargo build --release --target wasm32-unknown-unknown

OUT="$ROOT/src/wasm/polez"
mkdir -p "$OUT"
wasm-bindgen \
  --target web \
  --out-dir "$OUT" \
  --out-name polez \
  "$ROOT/vendor/polez-wasm/target/wasm32-unknown-unknown/release/polez_wasm.wasm"

echo "Wrote $OUT"
