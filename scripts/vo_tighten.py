#!/usr/bin/env python3
import os, re, shutil, subprocess, sys

PUNCT_MID = "，；：、,;:"
KEEP_MAX, SQUEEZE, MIN_GAP = 0.4, 0.10, 0.18
script, vodir = sys.argv[1], sys.argv[2].rstrip("/")
bak = vodir + "-收紧前"
os.makedirs(bak, exist_ok=True)

def dur(f): return float(subprocess.check_output(["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", f]))

HEAR = None
try:
    from faster_whisper import WhisperModel
    import difflib, numpy as np
    HEAR = WhisperModel("medium", device="cpu", compute_type="int8")
except ImportError:
    print("没有 faster_whisper：只收紧，不做识别比对。建议用 ~/.local/share/uv/tools/whisperx/bin/python 跑（加 HF_HUB_OFFLINE=1）")

def score(text, wav):
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", wav, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], capture_output=True, check=True).stdout
    heard = "".join(x.text for x in HEAR.transcribe(np.frombuffer(pcm, np.float32), language="zh", beam_size=5, initial_prompt="以下是普通话的句子。")[0])
    keep = lambda t: [c for c in t if "\u4e00" <= c <= "\u9fff"]
    return difflib.SequenceMatcher(a=keep(text), b=keep(heard), autojunk=False).ratio()

def level(f, target=-25.5, peak_cap=-5.0):
    err = subprocess.run(["ffmpeg", "-nostats", "-i", f, "-af", "ebur128=peak=sample", "-f", "null", "-"], capture_output=True, text=True).stderr
    I = float(re.findall(r"I:\s+(-[\d.]+) LUFS", err)[-1]); P = float(re.findall(r"Peak:\s+(-?[\d.]+) dBFS", err)[-1])
    g = min(target - I, peak_cap - P)
    if abs(g) > 0.3:
        tmp = f + ".tmp.wav"; subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", f, "-af", f"volume={g:.2f}dB", tmp], check=True); os.replace(tmp, f)

for row in open(script, encoding="utf-8"):
    if not row.strip(): continue
    i, text = row.strip().split("|", 1)
    src, b = os.path.join(vodir, i + ".wav"), os.path.join(bak, i + ".wav")
    if not os.path.exists(b): shutil.copy2(src, b)
    D = dur(b)
    err = subprocess.run(["ffmpeg", "-i", b, "-af", "silencedetect=noise=-34dB:d=0.12", "-f", "null", "-"], capture_output=True, text=True).stderr
    sil = [(float(a), float(c)) for a, c in zip(re.findall(r"silence_start: ([\d.]+)", err), re.findall(r"silence_end: ([\d.]+)", err))]
    sil = [(a, c) for a, c in sil if a > 0.1 and c < D - 0.1 and c - a >= MIN_GAP]
    n_keep = sum(text[:-1].count(p) for p in PUNCT_MID) + sum(text[:-1].count(p) for p in "。？！.?!")
    keep = set(sorted(sil, key=lambda s: s[1] - s[0], reverse=True)[:n_keep])
    cuts = []
    for a, c in sil:
        target = min(c - a, KEEP_MAX) if (a, c) in keep else SQUEEZE
        if c - a > target + 0.01: m = (a + c) / 2; cuts.append((m - (c - a - target) / 2, m + (c - a - target) / 2))
    if not cuts: shutil.copy2(b, src); level(src); print(f"{i} 不用收紧"); continue
    pts, t = [], 0.0
    for a, c in cuts: pts.append((t, a)); t = c
    pts.append((t, D))
    f = "".join(f"[0]atrim={a:.3f}:{c:.3f},asetpts=PTS-STARTPTS[s{k}];" for k, (a, c) in enumerate(pts)) + "".join(f"[s{k}]" for k in range(len(pts))) + f"concat=n={len(pts)}:v=0:a=1[o]"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", b, "-filter_complex", f, "-map", "[o]", src], check=True)
    level(src)
    if HEAR:
        before, after = score(text, b), score(text, src)
        if after < before - 1e-6:
            shutil.copy2(b, src); level(src); print(f"{i} 收紧后识别变差（{before:.0%}→{after:.0%}），退回原版"); continue
    squeezed = [f"{c - a:.2f}" for a, c in sil if (a, c) not in keep]
    print(f"{i} {D:.2f}s → {dur(src):.2f}s  压掉句中停顿 {squeezed}  {text}")
    assert dur(src) < D + 0.01 and dur(src) > D * 0.6, "长度不对，检查一下"
