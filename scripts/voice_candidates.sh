#!/bin/bash
set -u
OUT="${1:?缺输出目录}"; TEXT="${2:?缺试读句}"; shift 2
[ $# -eq 0 ] && set -- \
  "男声沉稳大气|成熟稳重的中年男声，企业宣传片旁白，声音浑厚有磁性，语气坚定可信，节奏沉稳有力，吐字清晰。" \
  "男声年轻有力|年轻有活力的男声，科技产品宣传片旁白，声音清亮干净，语气自信有冲劲，节奏明快，重音有力。" \
  "女声知性干练|知性干练的女声，像新闻主播，声音清晰饱满，语气专业可信、从容有力量，节奏利落，不拖音。" \
  "女声发布会|自信大方的女声，产品发布会主持人，声音明亮有质感，语气积极但不夸张，节奏明快稳定。"
mkdir -p "$OUT"; OUT="$(cd "$OUT" && pwd)"
cd "${BREEZE_DIR:-$HOME/promo-video/配音/breeze-tts-mlx}" || exit 1
list="$OUT/.list.txt"; : > "$list"; i=0
for item in "$@"; do
  i=$((i+1)); name="$(printf '%02d' $i)-${item%%|*}"; inst="${item#*|}"
  uv run python infer.py chkpt-full --text "$TEXT" --instruction "$inst" --seed 68 --output "$OUT/$name.wav" >/dev/null 2>&1
  whisperx "$OUT/$name.wav" --model medium --language zh --device cpu --compute_type int8 --output_dir "$OUT/asr" --output_format txt --no_align >/dev/null 2>&1
  pitch=$(python3 - "$OUT/$name.wav" <<'PY'
import subprocess, sys, numpy as np
raw = subprocess.run(['ffmpeg','-v','error','-i',sys.argv[1],'-ac','1','-ar','16000','-f','s16le','-'], capture_output=True).stdout
x = np.frombuffer(raw, np.int16).astype(float); fr = []; N = 640
for i in range(0, len(x) - N, 320):
    s = x[i:i+N]
    if np.sqrt((s**2).mean()) < 800: continue
    s = s - s.mean(); c = np.correlate(s, s, 'full')[N-1:]; lo, hi = 40, 228
    k = lo + int(np.argmax(c[lo:hi]))
    if c[k] > 0.3 * c[0]: fr.append(16000 / k)
print(f"{np.median(fr):.0f}" if fr else "?")
PY
)
  echo "$name  $(ffprobe -v error -show_entries format=duration -of csv=p=0 "$OUT/$name.wav")秒  音高约 ${pitch}Hz（男声一般 85-180，女声 165-300）  识别: $(tr -d '\n' < "$OUT/asr/$name.txt")"
  printf "file '%s'\nfile '%s'\n" "$OUT/$name.wav" "$OUT/.gap.wav" >> "$list"
done
ffmpeg -v error -y -f lavfi -i anullsrc=r=$(ffprobe -v error -show_entries stream=sample_rate -of csv=p=0 "$OUT/01-"*.wav):cl=mono -t 1.2 "$OUT/.gap.wav"
ffmpeg -v error -y -f concat -safe 0 -i "$list" -c:a pcm_s16le "$OUT/对比试听.wav" && rm -f "$list" "$OUT/.gap.wav"
echo "对比试听：$OUT/对比试听.wav（按上面顺序连着放，每段之间停 1.2 秒）"
