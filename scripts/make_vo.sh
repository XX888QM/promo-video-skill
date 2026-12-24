#!/bin/bash
set -u
LINES_FILE="${1:?缺台词文件}"; OUT="${2:?缺输出目录}"
STYLE="${3:-知性干练的女声，像新闻主播，声音清晰饱满，语气专业可信、从容有力量，节奏利落，不拖音。}"
TTS="${BREEZE_DIR:-$HOME/promo-video/配音/breeze-tts-mlx}"
mkdir -p "$OUT"; OUT="$(cd "$OUT" && pwd)"; LINES_FILE="$(cd "$(dirname "$LINES_FILE")" && pwd)/$(basename "$LINES_FILE")"
cd "$TTS" || exit 1
first_id=""; first_text=""
while IFS='|' read -r id text; do
  [ -z "${id// }" ] && continue
  case "$id" in \#*) continue ;; esac
  if [ -z "$first_id" ]; then first_id="$id"; first_text="$text"; fi
  if [ -s "$OUT/$id.wav" ]; then echo "skip $id"; continue; fi
  if [ "$id" = "$first_id" ]; then
    uv run python infer.py chkpt-full --text "$text" --instruction "$STYLE" --seed 68 --output "$OUT/$id.wav" >/dev/null 2>&1
  else
    uv run python infer.py chkpt-full --text "$text" --ref-audio "$OUT/$first_id.wav" --ref-text "$first_text" --instruction "$STYLE" --mode edit --seed 68 --output "$OUT/$id.wav" >/dev/null 2>&1
  fi
  echo "done $id $(ffprobe -v error -show_entries format=duration -of csv=p=0 "$OUT/$id.wav")s"
done < "$LINES_FILE"
echo VO-DONE
