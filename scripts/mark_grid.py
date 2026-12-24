#!/usr/bin/env python3
import json, subprocess, sys

rep, img, cw, ch, cols = sys.argv[1], sys.argv[2], int(sys.argv[3]), int(sys.argv[4]), int(sys.argv[5])
m = json.load(open(rep))["measured"]
secs = lambda a, b: range(int(a), int(b - 1e-6) + 1)
red, yellow = set(), set()
for h in (m.get("composition") or {}).get("holds", []): red.update(secs(h["start"], h["end"]))
for c in m.get("cuts") or []:
    if not c.get("registered"): red.add(int(c["t"]))
for r in m.get("stillRuns", []):
    if r["duration"] >= 1.0: yellow.update(secs(r["start"], r["end"]))
yellow -= red
boxes = [f"drawbox=x={s % cols * cw}:y={s // cols * ch}:w={cw}:h={ch}:color={col}:t=6"
         for col, ss in (("red", red), ("yellow", yellow)) for s in sorted(ss)]
if boxes:
    tmp = img + ".tmp.jpg"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", img, "-vf", ",".join(boxes), tmp], check=True)
    subprocess.run(["mv", tmp, img], check=True)
print(f"红框（要改）：{sorted(red) or '无'} 秒；黄框（看一眼）：{sorted(yellow) or '无'} 秒")
