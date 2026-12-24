#!/bin/bash
set -u
V="${1:?缺视频}"; O="${2:?缺输出目录}"; STEP="${3:-3}"
mkdir -p "$O/全片"
ffprobe -v error -show_entries format=duration:stream=codec_type,width,height,r_frame_rate -of compact "$V" | tee "$O/信息.txt"
ffmpeg -v error -y -i "$V" -vf "fps=1/$STEP,scale=384:-2,tile=6x4" "$O/全片/p%02d.jpg"
ffmpeg -v error -y -i "$V" -vn -ac 1 -ar 16000 "$O/audio.wav" && \
  whisperx "$O/audio.wav" --model medium --language zh --device cpu --compute_type int8 --output_dir "$O" --output_format srt --no_align >/dev/null 2>&1
echo "总览 $(ls "$O/全片" | wc -l | tr -d ' ') 张（每 ${STEP} 秒一帧）；配音文字：$O/audio.srt"
