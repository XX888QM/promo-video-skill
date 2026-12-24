#!/bin/bash
set -u
BIN="${REALESRGAN:-$HOME/promo-video/工具/Real-ESRGAN/realesrgan-ncnn-vulkan}"
IN="${1:?缺图片或目录}"; OUT="${2:?缺输出目录}"; W="${3:-}"
[ -x "$BIN" ] || { echo "没找到 Real-ESRGAN：$BIN（官方 macOS 包解压到 ~/promo-video/工具/Real-ESRGAN/）"; exit 1; }
mkdir -p "$OUT"
if [ -d "$IN" ]; then files=("$IN"/*.{jpg,jpeg,png,webp}); else files=("$IN"); fi
for f in "${files[@]}"; do
  [ -f "$f" ] || continue
  n="$(basename "${f%.*}")"; o="$OUT/$n-x4.png"
  "$BIN" -i "$f" -o "$o" -n realesrgan-x4plus -m "$(dirname "$BIN")/models" >/dev/null 2>&1 || { echo "失败：$f"; continue; }
  if [ -n "$W" ]; then sips --resampleWidth "$W" "$o" --out "$OUT/$n-${W}w.png" >/dev/null && rm "$o" && o="$OUT/$n-${W}w.png"; fi
  echo "$f → $o（$(sips -g pixelWidth -g pixelHeight "$o" | awk '/pixel/{printf "%s ", $2}')）"
done
