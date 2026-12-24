#!/usr/bin/env python3
import argparse, json, pathlib, re, subprocess, sys

def run(cmd):
    return subprocess.run(cmd, capture_output=True, text=True)

def duration(f):
    return float(run(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", str(f)]).stdout)

def silences(f, min_len):
    err = run(["ffmpeg", "-hide_banner", "-i", str(f), "-af", f"silencedetect=noise=-34dB:d={min_len}", "-f", "null", "-"]).stderr
    starts = [float(x) for x in re.findall(r"silence_start: ([0-9.]+)", err)]
    ends = [float(x) for x in re.findall(r"silence_end: ([0-9.]+)", err)]
    return list(zip(starts, ends))

def lufs(f):
    err = run(["ffmpeg", "-hide_banner", "-i", str(f), "-af", "ebur128", "-f", "null", "-"]).stderr
    m = re.findall(r"I:\s+(-?[0-9.]+) LUFS", err)
    return float(m[-1]) if m else None

def keep_segments(dur, gaps, keep):
    segs, cur = [], 0.0
    for s, e in gaps:
        if s < 0.05 or e > dur - 0.05:
            continue
        cut0, cut1 = s + keep / 2, e - keep / 2
        segs.append((cur, cut0)); cur = cut1
    segs.append((cur, dur))
    return segs

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("dir"); ap.add_argument("--max-pause", type=float, default=0.5)
    ap.add_argument("--keep", type=float, default=0.35); ap.add_argument("--lufs", type=float, default=-20.0)
    a = ap.parse_args()
    src = pathlib.Path(a.dir); out = src / "整理后"; out.mkdir(exist_ok=True)
    report = []
    for f in sorted(src.glob("*.wav")):
        dur = duration(f)
        segs = keep_segments(dur, silences(f, a.max_pause), a.keep)
        tmp = out / f"_{f.name}"
        if len(segs) > 1:
            parts = "".join(f"[0]atrim={s:.3f}:{e:.3f},asetpts=N/SR/TB[s{i}];" for i, (s, e) in enumerate(segs))
            chain, last = "", "s0"
            for i in range(1, len(segs)):
                chain += f"[{last}][s{i}]acrossfade=d=0.03:c1=tri:c2=tri[x{i}];"; last = f"x{i}"
            run(["ffmpeg", "-v", "error", "-y", "-i", str(f), "-filter_complex", parts + chain.rstrip(";"), "-map", f"[{last}]", "-c:a", "pcm_s16le", str(tmp)])
        else:
            run(["ffmpeg", "-v", "error", "-y", "-i", str(f), "-c:a", "pcm_s16le", str(tmp)])
        before = lufs(tmp)
        gain = a.lufs - before if before is not None else 0.0
        run(["ffmpeg", "-v", "error", "-y", "-i", str(tmp), "-af", f"volume={gain:.2f}dB,alimiter=limit=0.89:level=false", "-c:a", "pcm_s16le", str(out / f.name)])
        tmp.unlink()
        after_dur, after = duration(out / f.name), lufs(out / f.name)
        report.append({"句": f.stem, "原时长": round(dur, 2), "新时长": round(after_dur, 2), "剪掉停顿处": len(segs) - 1,
                       "原响度": before, "新响度": after})
        print(f"{f.stem}: {dur:.2f}s → {after_dur:.2f}s，剪停顿 {len(segs) - 1} 处，响度 {before} → {after} LUFS")
    (out / "整理记录.json").write_text(json.dumps(report, ensure_ascii=False, indent=1))
    print(f"结果在 {out}（原文件没动）")

if __name__ == "__main__":
    sys.exit(main())
