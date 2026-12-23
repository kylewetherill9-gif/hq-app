#!/bin/bash
# The tools behind captions, Edit with Claude and noise removal. Safe to run again: it skips what is already there.
#   bash install.sh --editing
# About 500 MB, all in app/hq/data. They run on this Mac; no video leaves it.
set -euo pipefail
DATA="$(cd "$(dirname "$0")/.." && pwd)/data"
PY="$DATA/whisper/venv/bin/python"
mkdir -p "$DATA/whisper/base.en" "$DATA/deepfilter"

# get <url> <file> <sha256>: downloads a file, and keeps it only when it is exactly the one HQ was tested with
get() {
  [ -f "$2" ] && [ "$(shasum -a 256 "$2" | cut -d' ' -f1)" = "$3" ] && return 0
  curl -fL --retry 3 --progress-bar -o "$2.part" "$1"
  [ "$(shasum -a 256 "$2.part" | cut -d' ' -f1)" = "$3" ] || { rm -f "$2.part"; echo "✗ $(basename "$2") isn't the file HQ was tested with, so it wasn't kept"; exit 1; }
  mv "$2.part" "$2"
}

echo "→ Python tools (reads speech, finds the beat, checks pictures)"
command -v uv >/dev/null 2>&1 || brew install uv
[ -x "$PY" ] || uv venv --quiet --python 3.12 "$DATA/whisper/venv"
uv pip install --quiet --python "$PY" 'faster-whisper==1.2.1' numpy pillow

echo "→ Speech model (145 MB)"
M=https://huggingface.co/Systran/faster-whisper-base.en/resolve/3d3d5dee26484f91867d81cb899cfcf72b96be6c
get "$M/config.json"    "$DATA/whisper/base.en/config.json"    f3bc3821e9fc76a27bae538e11ae5b677dcdd352b4600429ce7951d398569aeb
get "$M/tokenizer.json" "$DATA/whisper/base.en/tokenizer.json" 929c5252409436dce1b38a75d1abbcb5e132d170d8e324e4e04ed915fa2d22df
get "$M/vocabulary.txt" "$DATA/whisper/base.en/vocabulary.txt" ff77588746d3a2595d32ab5b69ffd7b95ce2441ac57533cb66fc3eb575a115cf
get "$M/model.bin"      "$DATA/whisper/base.en/model.bin"      2a166925539a16005f14ff328359f9b9adb9dc4fb631bb3b227526862e93e2ef

echo "→ Noise removal (30 MB)"
D=https://github.com/Rikorose/DeepFilterNet/releases/download/v0.5.6
if [ "$(uname -m)" = arm64 ]; then get "$D/deep-filter-0.5.6-aarch64-apple-darwin" "$DATA/deepfilter/deep-filter" 4601e7f4e4c03e59a4c5b5000216ef3add3e808799cfccd95e14e83ea4611081
else get "$D/deep-filter-0.5.6-x86_64-apple-darwin" "$DATA/deepfilter/deep-filter" d3be84003acb7c23e738ad7f70a158ec779a8d233a82e7fa3e717d112eb5b50f; fi
chmod +x "$DATA/deepfilter/deep-filter"

"$PY" -c "import faster_whisper, numpy, PIL" && "$DATA/deepfilter/deep-filter" --version >/dev/null && echo "✓ The editing tools are ready"
[ -d "/Applications/Google Chrome.app" ] || echo "  · Google Chrome isn't installed. HQ needs it to draw slides: https://www.google.com/chrome"
