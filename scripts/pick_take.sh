#!/bin/bash
set -u
TEXT="${1:?}"; REF="${2:?}"; REF_TEXT="${3:?}"; PREFIX="${4:?}"; STYLE="${5:-}"
MODE=clone; [ -n "$STYLE" ] && MODE=edit
REF="$(cd "$(dirname "$REF")" && pwd)/$(basename "$REF")"
mkdir -p "$(dirname "$PREFIX")"; PREFIX="$(cd "$(dirname "$PREFIX")" && pwd)/$(basename "$PREFIX")"
cd "${BREEZE_DIR:-$HOME/promo-video/配音/breeze-tts-mlx}" || exit 1
for seed in 11 22 33 44 55 66; do
  uv run python infer.py chkpt-full --text "$TEXT" --ref-audio "$REF" --ref-text "$REF_TEXT" ${STYLE:+--instruction "$STYLE"} --mode "$MODE" --seed "$seed" --output "$PREFIX-$seed.wav" >/dev/null 2>&1
  whisperx "$PREFIX-$seed.wav" --model medium --language zh --device cpu --compute_type int8 --output_dir "$(dirname "$PREFIX")/asr" --output_format txt --no_align >/dev/null 2>&1
  echo "seed=$seed 时长=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$PREFIX-$seed.wav") 停顿: $(ffmpeg -hide_banner -t 2.2 -i "$PREFIX-$seed.wav" -af silencedetect=noise=-30dB:d=0.05 -f null - 2>&1 | grep -oE "silence_(start|end): [0-9.]+" | sed 's/silence_//' | tr '\n' ' ')  识别: $(tr -d '\n' < "$(dirname "$PREFIX")/asr/$(basename "$PREFIX")-$seed.txt" 2>/dev/null)"
done
