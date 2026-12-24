import argparse
import glob
import io
import json
import os
import re
import subprocess

parser = argparse.ArgumentParser()
parser.add_argument('--vo', required=True)
parser.add_argument('--project', required=True)
parser.add_argument('--tsx', required=True, help='相对工程目录，例如 src/Promo/Main.tsx')
parser.add_argument('--asset-dir', default='promo')
parser.add_argument('--bgm')
parser.add_argument('--fps', type=int, default=30)
args = parser.parse_args()

vo_out = os.path.join(args.project, 'public', args.asset_dir, 'vo')
os.makedirs(vo_out, exist_ok=True)

def duration(path):
    out = subprocess.run(['ffprobe', '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path], capture_output=True, text=True, check=True)
    return float(out.stdout.strip())

frames = {}
for src in sorted(glob.glob(os.path.join(args.vo, '[0-9][0-9].wav'))):
    key = os.path.basename(src)[:2]
    dst = os.path.join(vo_out, key + '.wav')
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', src, '-af',
                    'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.08,areverse,'
                    'silenceremove=start_periods=1:start_threshold=-45dB:start_silence=0.12,areverse,'
                    'loudnorm=I=-16:TP=-1.5:LRA=11', '-ar', '48000', '-ac', '1', dst], check=True)
    frames[key] = round(duration(dst) * args.fps)
    print(key, f'{duration(dst):.2f}s', frames[key], '帧')
assert frames, '配音目录里没有 01.wav 这样的文件'

if args.bgm:
    subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', args.bgm, '-af', 'loudnorm=I=-18:TP=-1.5:LRA=11', '-b:a', '192k',
                    os.path.join(args.project, 'public', args.asset_dir, 'bgm.mp3')], check=True)
    print('配乐', os.path.basename(args.bgm), f'{duration(args.bgm):.1f}s')

path = os.path.join(args.project, args.tsx)
source = io.open(path, encoding='utf-8').read()
block = re.search(r'const VO_FRAMES: Record<string, number> = \{[\s\S]*?\n\};', source)
assert block, '源文件里没找到 VO_FRAMES 那一段'
new = 'const VO_FRAMES: Record<string, number> = {\n' + ''.join(f'  "{k}": {v},\n' for k, v in sorted(frames.items())) + '};'
io.open(path, 'w', encoding='utf-8').write(source.replace(block.group(0), new))
print(json.dumps(frames))
