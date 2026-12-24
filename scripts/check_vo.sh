#!/bin/bash
D="${1:?缺配音目录}"; mkdir -p "$D/asr"
for f in "$D"/*.wav; do
  n="$(basename "$f" .wav)"
  whisperx "$f" --model medium --language zh --device cpu --compute_type int8 --output_dir "$D/asr" --output_format txt --no_align >/dev/null 2>&1
  dur=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$f")
  lufs=$(ffmpeg -hide_banner -i "$f" -af ebur128 -f null - 2>&1 | grep -E "^\s+I:" | tail -1 | grep -oE "[-0-9.]+ LUFS")
  long=$(ffmpeg -hide_banner -i "$f" -af silencedetect=noise=-34dB:d=0.5 -f null - 2>&1 | grep -oE "silence_(start|end): [0-9.]+" | paste - - | awk -v d="$dur" '{s=$2; e=$4; if (s>0.05 && e<d-0.05) printf "%.2f-%.2f ", s, e}')
  echo "$n  ${dur}秒  ${lufs}  句中长停顿(>0.5s): ${long:-无}"
  echo "   识别: $(tr -d '\n' < "$D/asr/$n.txt")"
  echo "   开头停顿: $(ffmpeg -hide_banner -t 2.2 -i "$f" -af silencedetect=noise=-30dB:d=0.12 -f null - 2>&1 | grep -oE "silence_start: [0-9.]+" | sed 's/silence_start: //' | tr '\n' ' ')"
done
