#!/bin/bash
set -euo pipefail
COMP="${1:?缺合成名}"; OUT="${2:?缺输出文件}"; MODE="${3:-4k}"
SCALE=(--scale=2); [ "$MODE" = "1080" ] && SCALE=()
date "+开始 %H:%M:%S"
RAW="${OUT%.mp4}-raw.mp4"
npx remotion render "$COMP" "$RAW" --codec=h264 ${SCALE[@]+"${SCALE[@]}"} --crf=16 --jpeg-quality=96 --gl=angle --concurrency=12 --log=error
ffmpeg -loglevel error -y -i "$RAW" -c:v copy -af "aresample=48000,alimiter=limit=0.5:attack=2:release=60:level=false,loudnorm=I=-16:TP=-2.5:LRA=11,aresample=48000,alimiter=limit=0.72:attack=2:release=60:level=false" -ar 48000 -c:a aac -b:a 192k "$OUT" && rm "$RAW"
date "+结束 %H:%M:%S"
PREVIEW="${OUT%.mp4}-手机预览.mp4"
ffmpeg -loglevel error -y -i "$OUT" -vf scale=720:-2 -c:v libx264 -crf 27 -preset medium -c:a aac -b:a 128k "$PREVIEW"
ls -la "$OUT" "$PREVIEW" | awk '{print $5, $9}'
ffprobe -v error -show_entries format=duration:stream=width,height -of default=nw=1 "$OUT" | tr '\n' ' '; echo
