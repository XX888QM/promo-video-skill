#!/usr/bin/env python3
import os, re, subprocess, sys, json
import numpy as np
from faster_whisper import WhisperModel
from pypinyin import lazy_pinyin
import cn2an
LINES, OUT = sys.argv[1], sys.argv[2]
MAX_ERR = int(os.environ.get("VO_MAX_ERR", "1"))
LIB = os.path.expanduser("~/promo-video/配音/声音库"); TTS = os.path.expanduser("~/promo-video/配音/breeze-tts-mlx")
REF = os.environ.get("VO_REF", f"{LIB}/参考.wav"); REF_TEXT = os.environ.get("VO_REF_TEXT", "")
STYLE = "知性干练的女声，像新闻主播，吐字清晰、字正腔圆，声音饱满，语气专业可信、从容有力量，节奏利落，不拖音。"
TRIES = [("不随机", ["--mode", "edit", "--instruction", STYLE, "--greedy"], 68)] + [("克隆低随机", ["--mode", "clone", "--cfg-scale", "1", "--temperature", "0.6", "--top-p", "0.9"], s) for s in (11, 22, 33)]
def norm(s):
    s = re.sub(r"(\d+(?:\.\d+)?)\s*%", lambda m: "百分之" + m.group(1), s)
    s = s.replace("G", "计").replace("g", "计").replace("S", "爱斯")
    try: s = cn2an.transform(s, "an2cn")
    except Exception: pass
    return [p.rstrip("g") for p in lazy_pinyin(re.sub(r"[^一-鿿]", "", s.replace("两", "二")))]
def dist(a, b):
    d = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        p, d[0] = d[0], i
        for j, y in enumerate(b, 1): p, d[j] = d[j], min(d[j] + 1, d[j - 1] + 1, p + (x != y))
    return d[-1]
assert dist(norm("大G卖两千"), norm("大计卖2000")) == 0 and dist(norm("摊开看看"), norm("参开看看")) == 1
os.makedirs(OUT, exist_ok=True); model = WhisperModel("medium", device="cpu", compute_type="int8"); log = {}
def hear(wav):
    pcm = subprocess.run(["ffmpeg", "-v", "error", "-i", wav, "-ac", "1", "-ar", "16000", "-f", "f32le", "-"], capture_output=True).stdout
    return "".join(s.text for s in model.transcribe(np.frombuffer(pcm, np.float32), language="zh", beam_size=5, initial_prompt="以下是普通话的句子。")[0])
ALL = [l.rstrip("\n").split("|", 1) for l in open(LINES) if "|" in l]
if os.environ.get("VO_ENGINE", "index") == "index":
    IDX = os.path.expanduser("~/promo-video/配音/index-tts"); GEN = os.path.join(os.path.dirname(os.path.abspath(__file__)), "index_gen.py")
    checked = set()
    for rnd, seed in enumerate((11, 22, 33)):
        subprocess.run(["uv", "run", "python", GEN, os.path.abspath(LINES), os.path.abspath(OUT), str(seed)], cwd=IDX, env={**os.environ, "PYTHONPATH": "."}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        redo = 0
        for id_, text in ALL:
            out = f"{OUT}/{id_}.wav"
            if id_ in checked or not os.path.exists(out): continue
            heard = hear(out); e = dist(norm(text), norm(heard))
            keep = log.get(id_)
            if keep is None or e < keep["错字"]:
                log[id_] = {"错字": e, "用的设置": "IndexTTS2.5", "种子": seed, "识别": heard}
                if os.path.exists(out + ".best"): os.remove(out + ".best")
                if e > MAX_ERR and rnd < 2: os.replace(out, out + ".best"); redo += 1
                else: checked.add(id_)
            else:
                if rnd < 2: os.remove(out); redo += 1
                else: os.replace(out + ".best", out) if os.path.exists(out + ".best") else None; checked.add(id_)
        json.dump(log, open(f"{OUT}/核对记录.json", "w"), ensure_ascii=False, indent=1)
        print(f"第 {rnd + 1} 轮：{len(checked)}/{len(ALL)} 句达标，{redo} 句重来", flush=True)
        if not redo: break
    for id_, _ in ALL:
        if not os.path.exists(f"{OUT}/{id_}.wav") and os.path.exists(f"{OUT}/{id_}.wav.best"): os.replace(f"{OUT}/{id_}.wav.best", f"{OUT}/{id_}.wav")
    for id_, _ in ALL: print(f"{id_} 错{log[id_]['错字']}字{'' if log[id_]['错字'] <= MAX_ERR else '  ← 三轮都没达标，留的是错最少的一版，要人听'}", flush=True)
    print("VO-DONE", flush=True); sys.exit(0)
for l in open(LINES):
    if "|" not in l: continue
    id_, text = l.rstrip("\n").split("|", 1); out = f"{OUT}/{id_}.wav"
    if os.path.exists(out) and os.path.getsize(out) > 0: continue
    best = None
    for name, args, seed in TRIES:
        tmp = f"{OUT}/_{id_}.wav"
        subprocess.run(["uv", "run", "python", "infer.py", "chkpt-full", "--text", text, "--ref-audio", REF, "--ref-text", REF_TEXT, "--seed", str(seed), "--output", tmp] + args, cwd=TTS, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        heard = hear(tmp)
        e = dist(norm(text), norm(heard))
        if best is None or e < best[0]: best = (e, name, seed, heard); os.replace(tmp, out)
        if e <= MAX_ERR: break
    log[id_] = {"错字": best[0], "用的设置": best[1], "种子": best[2], "识别": best[3]}
    print(f"{id_} 错{best[0]}字 {best[1]}{'' if best[0] <= MAX_ERR else '  ← 试了 4 种还没达标，留的是错最少的一版，要人听'}", flush=True)
    json.dump(log, open(f"{OUT}/核对记录.json", "w"), ensure_ascii=False, indent=1)
print("VO-DONE", flush=True)
