#!/bin/bash
set -euo pipefail

row() {
  local fps t
  fps=$(ffprobe -v error -select_streams v:0 -show_entries stream=r_frame_rate -of csv=p=0 "$1")
  t=$(python3 -c "from fractions import Fraction as F; print(float(max(F(0), (F($2) - F(5, 4)) / F('$fps'))))")
  ffmpeg -v error -y -ss "$t" -i "$1" -filter_complex \
    "[0:v]trim=end_frame=2,scale=420:-2,split=3[a][b][c];[a]trim=end_frame=1[x];[b]tblend=all_mode=average[y];[c]trim=start_frame=1,setpts=PTS-STARTPTS[z];[x][y][z]hstack=3" \
    -frames:v 1 "$3"
}

if [ "${1:-}" = "--selftest" ]; then
  T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
  ffmpeg -v error -y -f lavfi -i "color=black:s=320x180:r=30:d=1" -f lavfi -i "color=white:s=320x180:r=30:d=1" \
    -filter_complex "[0][1]concat=n=2" -c:v libx264 -pix_fmt yuv420p "$T/a.mp4"
  bash "$0" "$T/a.mp4" "$T/o.png" 30 29 >/dev/null
  px() { ffmpeg -v error -i "$T/o.png" -vf "crop=20:20:$1:$2,scale=1:1" -f rawvideo -pix_fmt gray - | od -An -tu1 | tr -d ' '; }
  got="$(px 200 100) $(px 620 100) $(px 1040 100) $(px 200 336) $(px 620 336) $(px 1040 336)"
  python3 -c "
v=[int(x) for x in '$got'.split()]
assert v[0]<40 and 90<v[1]<170 and v[2]>215, ('第30帧一行应是黑灰白', v)
assert max(v[3:])<40, ('第29帧一行应全黑', v)
print('seam 自检通过', v)"
  exit 0
fi

V="${1:?缺成片}"; O="${2:?缺输出.png}"; shift 2
[ $# -ge 1 ] || { echo "至少给一个帧号" >&2; exit 2; }
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
ins=(); n=0
for k in "$@"; do
  [[ "$k" =~ ^[0-9]+$ ]] && [ "$k" -ge 1 ] || { echo "帧号要是不小于 1 的整数：$k" >&2; exit 2; }
  row "$V" "$k" "$T/$n.png"; ins+=(-i "$T/$n.png"); n=$((n+1))
  echo "第 $n 行：第 $((k-1)) 帧 | 叠图 | 第 $k 帧"
done
if [ "$n" = 1 ]; then cp "$T/0.png" "$O"; else ffmpeg -v error -y "${ins[@]}" -filter_complex "vstack=inputs=$n" -frames:v 1 "$O"; fi
echo "叠图：$O"
