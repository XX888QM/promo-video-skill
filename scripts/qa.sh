#!/bin/bash
set -u
if [ "$#" -gt 4 ] || { [ "$#" -eq 4 ] && [ "$4" != "--finish" ]; }; then
  echo "第四个参数仅支持 --finish" >&2
  exit 2
fi
if [ "${4:-}" = "--finish" ]; then
  if [ -t 0 ]; then echo "交付复盘需要标准输入" >&2; exit 2; fi
  exec 3<&0 </dev/null
fi
QA_FPS=${QA_FPS-30}
case "$QA_FPS" in
  24|25|30|50|60) ;;
  *) echo "QA_FPS 只能是 24、25、30、50、60" >&2; exit 2 ;;
esac
F="${1:?缺成片}"; READ="${2:-}"; S="$(cd "$(dirname "$(readlink -f "$0")")" && pwd)"
O="${3:-${TMPDIR:-/tmp}/qa-$(basename "${F%.mp4}")}"; mkdir -p "$O" || exit 1
if [ "${4:-}" = "--finish" ] && { [ -e "$O/stillness" ] || [ -e "$O/每秒一帧.jpg" ]; }; then
  echo "交付检查请使用新的输出目录" >&2
  exit 1
fi
FAIL=0
verdict() { if [ "$1" = 1 ]; then echo "  过    $2"; else echo "  不过  $2"; FAIL=$((FAIL+1)); fi; }

echo "== 硬指标"
VIDEO=$(ffprobe -v error -select_streams v:0 -show_entries stream=width,height,r_frame_rate -of csv=p=0 "$F") || exit 1
IFS=, read -r W H R <<< "$VIDEO"
D=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$F") || exit 1
verdict "$(python3 -c "w,h=$W,$H;print(int(min(w,h)>=720 and (abs(w/h-9/16)<0.01 or abs(w/h-16/9)<0.01)))")" "规格 ${W}×${H}，时长 ${D} 秒（要 9:16 或 16:9，短边 ≥720）"
verdict "$(python3 -c "a,b='$R'.split('/');print(int(abs(int(a)/int(b)-$QA_FPS)<0.01))")" "帧率 ${R}（要 ${QA_FPS}）"
LOUD=$(ffmpeg -xerror -hide_banner -nostats -i "$F" -af ebur128=peak=true -vn -f null - 2>&1) || { echo "响度检测失败，未写回" >&2; exit 1; }
I=$(echo "$LOUD" | awk '/^ *I:/{v=$2} END{print v}'); P=$(echo "$LOUD" | awk '/^ *Peak:/{v=$2} END{print v}')
verdict "$(python3 -c "print(int(abs($I+16)<=2))")" "响度 $I LUFS（要 -16±2）"
verdict "$(python3 -c "print(int($P<=-1.5))")" "真峰值 $P dBFS（要 ≤ -1.5）"
BLACK=$(ffmpeg -xerror -hide_banner -nostats -i "$F" -vf "scale=320:-2,blackdetect=d=0.05:pix_th=0.06" -an -f null - 2>&1) || { echo "黑帧检测失败，未写回" >&2; exit 1; }
BLACK=$(printf '%s\n' "$BLACK" | grep -oE "black_start:[0-9.]+ black_end:[0-9.]+" | tr '\n' ' ')
verdict "$([ -z "$BLACK" ] && echo 1 || echo 0)" "黑帧：${BLACK:-没有}"
SIL=$(ffmpeg -xerror -hide_banner -nostats -i "$F" -af silencedetect=noise=-50dB:d=1.5 -vn -f null - 2>&1) || { echo "静音检测失败，未写回" >&2; exit 1; }
SIL=$(printf '%s\n' "$SIL" | grep -oE "silence_start: [0-9.]+" | awk -v d="$D" '$2>0.5 && $2<d-1 {printf "%.1fs ", $2}')
verdict "$([ -z "$SIL" ] && echo 1 || echo 0)" "片中 1.5 秒以上静音：${SIL:-没有}"
FL=$(node "$S/flash.mjs" "$F" "${QA_FLASH_OK:-}"); FLOK=$?
verdict "$([ $FLOK = 0 ] && echo 1 || echo 0)" "$(echo "$FL" | paste -sd ' ' -)"

echo "== 提示（自己看，不自动判）"
if [ -n "${QA_REGIONS:-}" ]; then
  echo "-- 局部动作（可见更新次数不代表素材帧率，疑点需回放）"
  if LOCAL_REPORT=$(node "$S/local-motion.mjs" "$F" "$QA_REGIONS") &&
     (set -C; printf '%s\n' "$LOCAL_REPORT" > "$O/local-motion.json"); then
    echo "局部报告：$O/local-motion.json"
    printf '%s\n' "$LOCAL_REPORT" | node -e '
      for (const r of JSON.parse(require("node:fs").readFileSync(0,"utf8")).regions) {
        const ranges = r.candidates.map(c => c.start+"–"+c.end+" 秒").join("、");
        console.log(r.id, r.status, r.reason, ranges);
      }' || verdict 0 "局部报告无法解析"
  else
    verdict 0 "局部检查未完成，核对视频、区域标记和输出目录，勿沿用旧报告"
  fi
fi
echo "-- 画面停住超过 0.5 秒（没有输出 = 没有）"
ffmpeg -hide_banner -i "$F" -vf "scale=540:-2,freezedetect=n=-60dB:d=0.5" -map 0:v -f null - 2>&1 | grep -oE "freeze_(start|duration): [0-9.]+" | paste - -
echo "-- 构图停留和硬切（快门白闪那一帧可以保留，其他一帧换场都要改成连续过渡）"
node "$S/stillness.mjs" --video "$F" --out "$O/stillness" ${READ:+--reading "$READ"} --benchmark ep08-d07-v04
ROWS=$(python3 -c "import math;print(math.ceil($D/16))")
ffmpeg -v error -y -i "$F" -vf "fps=1,scale=180:-2,tile=16x$ROWS" -frames:v 1 "$O/每秒一帧.jpg" && echo "-- 总览图：$O/每秒一帧.jpg"
CH=$(( $(ffprobe -v error -show_entries stream=height -of csv=p=0 "$O/每秒一帧.jpg") / ROWS ))
python3 "$S/mark_grid.py" "$O/stillness/stillness.json" "$O/每秒一帧.jpg" 180 "$CH" 16
GRID=$?

echo
if [ $FAIL = 0 ]; then echo "== 结论：硬指标全过（还要自己看总览图、让用户听）"; else echo "== 结论：$FAIL 项不过，不交付"; exit 1; fi
if [ "${4:-}" = "--finish" ]; then
  if [ "$GRID" != 0 ] || [ ! -s "$O/stillness/stillness.json" ] || [ ! -s "$O/每秒一帧.jpg" ]; then
    echo "本次检查报告不完整，未写回" >&2
    exit 1
  fi
  python3 -B "$S/recap.py" finish <&3 || exit 2
fi
