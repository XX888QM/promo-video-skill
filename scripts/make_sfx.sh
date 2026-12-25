#!/bin/bash
set -e
SCRIPT_DIR=$(dirname "$(readlink -f "$0")")
if [ "${1:-}" = "--kit" ]; then
  shift
  exec node "$SCRIPT_DIR/sfx-kit.mjs" "$@"
fi
LIB="${SHOTCRAFT_DIR:-$SCRIPT_DIR/../../video-shotcraft}/assets/audio"
if [ ! -r "$LIB/ATTRIBUTION.md" ] || [ ! -d "$LIB/sfx" ]; then
  echo "音效库或授权清单不可用：$LIB" >&2
  exit 1
fi
DEFAULT="clock-tick-single countdown-bleeps clock-knob-spin
air-woosh-quick sweep-fast-small whoosh-swirl wind-swoosh-short swoosh-slow
bass-hit-short impact-deep-whoosh impact-cine-big impact-epic-trailer hit-fast-exciting
shimmer-sparkle-sweep sparkle-touch chime-crystal
paper-page-turn paper-slide paper-move-quick sand-swish paper-wind-blow
typewriter-hit-soft marker-pen-line ui-message-pop ui-confirm-tone switch-click-quick camera-shutter-hard"

allowed() { grep -E '^\| `[^`]+\.mp3`' "$LIB/ATTRIBUTION.md" | grep '`sfx/' | grep 'https://' | grep -v '无法反查\|待考\|复核' \
  | sed -E 's/^\| `([^`]+)\.mp3` \| `sfx\/([a-z]+)\/`.*/\2 \1/' | sort -u; }

if [ "$1" = "--list" ]; then allowed | awk '{a[$1]=a[$1]" "$2} END{for(k in a) print k":"a[k]}' | sort; exit 0; fi
O="${1:?缺输出目录}"; shift; mkdir -p "$O"
NAMES="${*:-$DEFAULT}"

ffmpeg -loglevel error -y -f lavfi -i "anoisesrc=d=0.55:c=pink:a=0.9" -af "highpass=f=400,lowpass=f=5000,afade=t=in:d=0.28:curve=exp,afade=t=out:st=0.28:d=0.27,volume=1.6" "$O/whoosh.wav"
ffmpeg -loglevel error -y -f lavfi -i "anoisesrc=d=0.05:c=white:a=1" -f lavfi -i "anoisesrc=d=0.07:c=white:a=1" -filter_complex "[0]highpass=f=2500,afade=t=out:d=0.05[a];[1]highpass=f=1800,afade=t=out:d=0.07,adelay=90[b];[a][b]amix=inputs=2:normalize=0,volume=1.4" "$O/shutter.wav"
ffmpeg -loglevel error -y -f lavfi -i "sine=f=95:d=0.22" -f lavfi -i "anoisesrc=d=0.06:c=brown:a=1" -filter_complex "[0]afade=t=out:d=0.22:curve=exp[a];[1]lowpass=f=900,afade=t=out:d=0.06[b];[a][b]amix=inputs=2:normalize=0,volume=2" "$O/stamp.wav"
ffmpeg -loglevel error -y -f lavfi -i "anoisesrc=d=1.6:c=pink:a=0.8" -f lavfi -i "aevalsrc='0.35*sin(2*PI*(120*t+260*t*t))':d=1.6" -filter_complex "[0]highpass=f=300,afade=t=in:d=1.5:curve=exp[n];[1]afade=t=in:d=1.4:curve=exp[s];[n][s]amix=inputs=2:normalize=0,afade=t=out:st=1.55:d=0.05,volume=0.8" "$O/riser.wav"

node "$SCRIPT_DIR/sfx_synth.mjs" "$O" "${SFX_SEED:-1}"

OK=$(allowed)
for n in $NAMES; do
  line=$(echo "$OK" | awk -v n="$n" '$2==n')
  [ -n "$line" ] || { echo "拒绝：$n 不在授权查得到的清单里（make_sfx.sh --list 看能用的）" >&2; exit 1; }
  src="$LIB/sfx/${line%% *}/$n.mp3"
  peak=$(ffmpeg -nostats -i "$src" -af "silenceremove=start_periods=1:start_threshold=-50dB,volumedetect" -f null - 2>&1 | sed -n 's/.*max_volume: \(-*[0-9.]*\) dB/\1/p')
  ffmpeg -loglevel error -y -i "$src" -af "silenceremove=start_periods=1:start_threshold=-50dB,volume=$(echo "-6 - ($peak)" | bc)dB" -ar 48000 -ac 2 "$O/$n.wav"
done
ls "$O" | wc -l | xargs echo "音效个数："
