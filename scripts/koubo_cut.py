#!/usr/bin/env python3
import difflib, json, math, re, subprocess, sys
from fractions import Fraction
from pathlib import Path

import numpy as np

USAGE = '真人口播粗剪：原片 → 剪掉口误、卡壳、重说 → 初剪（交给 zm-talk-visual 配画面）。规矩见 参考/口播粗剪.md。\n\n用 whisperx 自带的 python 跑（有 numpy）：P=~/.local/share/uv/tools/whisperx/bin/python\n  $P koubo_cut.py prep  原片.mp4 工作目录   转文字（精确到字）+ 量音量 → 逐字稿.md、剪辑表.json（空表）\n  （人 / 大模型读逐字稿，自己决定删哪里，填剪辑表.json）\n  $P koubo_cut.py check 工作目录            逐刀查：有没有切在字上 / 声音里（不过 = 退出码 1，并给出安全的切点）\n  $P koubo_cut.py audio 工作目录            只出声音：试听.m4a + 每 2 分钟一段；再转一遍文字，核对切口有没有吃字、有没有残留重复\n  $P koubo_cut.py video 工作目录            用户听过点头（剪辑表里填了「用户确认」）才渲染 初剪.mp4\n\n脚本只干机械活：提取、量、剪、核对。删哪一句由大模型读稿决定，脚本不许自动删。\n\n剪辑表.json（时间全是原片的绝对秒数，不写「第几段」，加刀减刀互不影响）：\n  {"原片": "/…/a.mp4",\n   "删":   [[12.40, 15.20, "说错重录，留后一遍"]],\n   "压停顿": [[41.00, 44.80, 0.7, "想词卡壳，压到 0.7 秒"]],\n   "用户确认": ""}\n'
SR = 48000
HOP = 0.01
FADE = 0.015
MODEL = "large-v3"

def run(cmd, **kw):
    r = subprocess.run([str(c) for c in cmd], capture_output=True, **kw)
    if r.returncode:
        sys.exit(f"失败：{' '.join(map(str, cmd))[:300]}\n{r.stderr.decode(errors='ignore')[-1500:]}")
    return r.stdout

def probe(src):
    j = json.loads(run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                        "stream=r_frame_rate,color_transfer,color_primaries,color_space:format=duration", "-of", "json", src]))
    return j["streams"][0], float(j["format"]["duration"])

def asr(wav, out):
    run(["whisperx", wav, "--model", MODEL, "--language", "zh", "--device", "cpu", "--compute_type", "int8",
         "--chunk_size", "8", "--threads", "12", "--output_dir", out, "--output_format", "json"])
    j = json.loads((Path(out) / (Path(wav).stem + ".json")).read_text())
    chars = []
    for seg in j["segments"]:
        for w in seg.get("words", []):
            t = re.sub(r"[\s，。,.!！？?、：:；;“”\"']", "", w["word"])
            if not t:
                continue
            if "start" in w:
                chars.append([t, round(w["start"], 3), round(w["end"], 3)])
            elif chars:
                chars[-1][0] += t
    return chars

def levels(wav):
    x = np.frombuffer(run(["ffmpeg", "-v", "error", "-i", wav, "-ac", "1", "-ar", "16000", "-f", "s16le", "-"]), np.int16).astype(np.float32) / 32768
    n = int(16000 * HOP)
    hi = np.diff(x, n=2, prepend=[0, 0])
    f = lambda y: 20 * np.log10(np.sqrt(np.add.reduceat(y * y, np.arange(0, len(y) // n * n, n)) / n) + 1e-6)
    out = []
    for y in (x, hi):
        db = f(y)
        real = db[db > -100]
        floor = float(np.percentile(real, 10)) if len(real) else -60.0
        top = float(np.percentile(real, 90)) if len(real) else -20.0
        out.append((db, min(floor + 10, (floor + top) / 2)))
    return out

class Voice:
    def __init__(self, wav):
        self.bands = levels(wav)

    def on(self, a, b):
        i, j = max(0, int(a / HOP)), max(0, math.ceil(b / HOP))
        m = None
        for db, th in self.bands:
            v = db[i:j] > th
            m = v if m is None else (m | v)
        return float(m.sum()) * HOP if m is not None and len(m) else 0.0

    def db(self, t):
        db = self.bands[0][0]
        return float(db[min(len(db) - 1, max(0, int(t / HOP)))])

    def quiet_near(self, t, reach=0.6, win=0.14):
        best = None
        for k in range(int(2 * reach / HOP) + 1):
            c = t - reach + k * HOP
            if c >= 0 and self.on(c - win / 2, c + win / 2) == 0 and (best is None or abs(c - t) < abs(best - t)):
                best = c
        return best

def phrases(chars):
    lines, cur = [], []
    for c in chars:
        if cur and c[1] - cur[-1][2] > 0.45:
            lines.append(cur); cur = []
        cur.append(c)
    if cur:
        lines.append(cur)
    return lines

def load(d):
    d = Path(d)
    table = json.loads((d / "剪辑表.json").read_text())
    info = json.loads((d / "info.json").read_text())
    return d, table, info, json.loads((d / "逐字.json").read_text())

def keeps(table, info):
    fps, dur = Fraction(info["fps"]), info["dur"]
    drop = []
    for a, b, *why in table["删"]:
        drop.append((a, b, why[0] if why else ""))
    for a, b, keep, *why in table["压停顿"]:
        if b - a > keep:
            drop.append((a + keep / 2, b - keep / 2, why[0] if why else "压停顿"))
    drop.sort()
    for a, b, why in drop:
        if not 0 <= a < b <= dur + 0.05:
            sys.exit(f"剪辑表有误：{a}～{b}（{why}）不在 0～{dur:.2f} 秒内，或者起止写反了")
    total = int(dur * fps)
    out, pos = [], 0
    for a, b, _ in drop:
        fa, fb = math.ceil(a * fps), int(b * fps)
        if fa > pos:
            out.append((pos, min(fa, total)))
        pos = max(pos, fb)
    if pos < total:
        out.append((pos, total))
    return [(a, b) for a, b in out if b > a], fps

def prep(src, d):
    src, d = Path(src).resolve(), Path(d)
    if not src.exists():
        sys.exit(f"找不到原片：{src}")
    d.mkdir(parents=True, exist_ok=True)
    v, dur = probe(src)
    run(["ffmpeg", "-v", "error", "-y", "-i", src, "-map", "0:a:0", "-af", "aresample=async=1:first_pts=0",
         "-ac", "2", "-ar", SR, "-c:a", "pcm_s16le", d / "原声.wav"])
    run(["ffmpeg", "-v", "error", "-y", "-i", d / "原声.wav", "-ac", "1", "-ar", "16000", d / "识别用.wav"])
    if v.get("color_transfer") in ("arib-std-b67", "smpte2084"):
        print("注意：原片是 HDR，初剪会照样保留 HDR；进 Remotion 配画面前要先转成普通颜色，不然人脸会发灰。下次拍之前把手机的 HDR 视频关掉最省事")
    (d / "info.json").write_text(json.dumps({"src": str(src), "fps": v["r_frame_rate"], "dur": dur, "color": v}, ensure_ascii=False))
    chars = asr(d / "识别用.wav", d)
    (d / "逐字.json").write_text(json.dumps(chars, ensure_ascii=False))
    voice = Voice(d / "识别用.wav")

    lines = phrases(chars)
    text = lambda l: "".join(c[0] for c in l)
    md = [f"# 逐字稿：{src.name}（{dur:.1f} 秒，{len(chars)} 字）", "", "时间是原片绝对秒数，填剪辑表直接抄。", ""]
    for k, l in enumerate(lines):
        gap = (lines[k + 1][0][1] if k + 1 < len(lines) else dur) - l[-1][2]
        md.append(f"[{l[0][1]:.2f}～{l[-1][2]:.2f}] {text(l)}" + (f"　　（后面停 {gap:.2f} 秒）" if gap > 0.8 else ""))

    look = []
    pts = [0.0] + [x for c in chars for x in (c[1], c[2])] + [dur]
    for a, b in zip(pts[::2], pts[1::2]):
        talk = voice.on(a, b)
        if b - a > 0.3 and talk > 0.25:
            look.append((a, b, f"有 {talk:.2f} 秒声音但没认出字：可能是说了一半的废话、咳嗽，或者两遍被认成一遍"))
        elif b - a > 0.8:
            look.append((a, b, f"停顿 {b - a:.2f} 秒：想词 / 换段就压到 0.6～0.8，强调用的停顿别动"))
    for t, a, b in chars:
        if b - a > 0.6 * max(1, len(t)) and voice.on(a, b) > 0.45:
            look.append((a, b, f"「{t}」拖了 {b - a:.2f} 秒：快速改口重说常被认成一个字，重点听"))
    for i, l in enumerate(lines):
        for m in lines[i + 1:i + 4]:
            x, y = text(l), text(m)
            s = difflib.SequenceMatcher(None, x, y, autojunk=False)
            head = next((k for k, (p, q) in enumerate(zip(x, y)) if p != q), min(len(x), len(y)))
            if head >= 3 or (min(len(x), len(y)) >= 4 and s.ratio() > 0.6):
                look.append((l[0][1], m[-1][2], f"疑似重说：「{x}」 → 「{y}」，留最后一遍"))
                break
    flat = "".join(c[0] for c in chars)
    own = [c for c in chars for _ in c[0]]
    for m in re.finditer(r"(.{2,40})\1", flat):
        a, mid, b = own[m.start()], own[m.start() + len(m[1])], own[m.end() - 1]
        look.append((a[1], b[2], f"连着重复「{m[1]}」：前一遍 {a[1]:.2f} 起，后一遍 {mid[1]:.2f} 起。口误就删前一遍，强调就留"))
    md += ["", f"## 要重点看的 {len(look)} 处（只是线索，删不删自己读稿定；它没列的口误也要自己找）", ""]
    md += [f"- [{a:.2f}～{b:.2f}] {w}" for a, b, w in sorted(look)]
    (d / "逐字稿.md").write_text("\n".join(md) + "\n")
    t = d / "剪辑表.json"
    if not t.exists():
        t.write_text(json.dumps({"原片": str(src), "删": [], "压停顿": [], "用户确认": ""}, ensure_ascii=False, indent=1))
    lost = sum(voice.on(a, b) for a, b in zip(pts[::2], pts[1::2]) if voice.on(a, b) > 1)
    if lost:
        print(f"注意：有 {lost:.1f} 秒声音没认出字（看逐字稿最后的清单），这几处要听了再决定，别当没说话删掉")
    print(f"逐字稿：{d / '逐字稿.md'}（{len(lines)} 行，线索 {len(look)} 处）\n剪辑表：{t}")

def check(d):
    d, table, info, chars = load(d)
    segs, fps = keeps(table, info)
    voice, bad = Voice(d / "识别用.wav"), 0
    total = int(info["dur"] * fps)
    for k, (fa, fb) in enumerate(segs):
        for t, side in ((float(fa / fps), "起"), (float(fb / fps), "止")):
            if (side == "起" and fa == 0) or (side == "止" and fb >= total):
                continue
            if voice.on(t - 0.06, t + 0.06) > 0:
                bad += 1
                hit = next((c for c in chars if c[1] - 0.05 < t < c[2] + 0.05), None)
                q = voice.quiet_near(t)
                print(f"  不过  {t:.2f}s（第 {k + 1} 段{side}点，{voice.db(t):.0f} dB）"
                      + (f"切在「{hit[0]}」字上" if hit else "切在声音里，可能吃掉轻音或换气")
                      + (f"；附近没声音的点：{q:.2f}s" if q is not None else "；前后 0.6 秒都有声音，换个地方切"))
            elif side == "止" and 0 < voice.on(t, t + 0.25):
                print(f"  留意  {t:.2f}s（第 {k + 1} 段止点）后面 0.25 秒内还有声音：确认不是「势」「题」这种轻音尾字")
        if (fb - fa) / fps < 0.5:
            print(f"  留意  第 {k + 1} 段只有 {float((fb - fa) / fps):.2f} 秒，画面会一闪")
    kept = float(sum(b - a for a, b in segs) / fps)
    print(f"{len(segs)} 段，{info['dur']:.1f} 秒 → {kept:.1f} 秒；" + (f"{bad} 刀不过" if bad else "每刀都切在没声音的地方"))
    return bad

def splice(d, segs, fps):
    raw = np.frombuffer(run(["ffmpeg", "-v", "error", "-i", d / "原声.wav", "-f", "s16le", "-"]), np.int16).reshape(-1, 2)
    n = int(FADE * SR)
    ramp = np.linspace(0, 1, n, dtype=np.float32)[:, None]
    out = []
    for a, b in segs:
        s, e = round(a / fps * SR), round(b / fps * SR)
        x = raw[s:e].astype(np.float32)
        if len(x) < e - s:
            x = np.vstack([x, np.zeros((e - s - len(x), 2), np.float32)])
        if len(x) > 2 * n:
            x[:n] *= ramp; x[-n:] *= ramp[::-1]
        out.append(x)
    f = d / "剪后.wav"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "s16le", "-ar", str(SR), "-ac", "2", "-i", "-", str(f)],
                   input=np.vstack(out).astype(np.int16).tobytes(), check=True)
    return f

def audio(d):
    d, table, info, chars = load(d)
    if check(d):
        sys.exit("先把上面不过的刀改好（剪辑表.json），再出声音")
    segs, fps = keeps(table, info)
    wav = splice(d, segs, fps)
    run(["ffmpeg", "-v", "error", "-y", "-i", wav, "-c:a", "aac", "-b:a", "160k", d / "试听.m4a"])
    for old in d.glob("试听-*.m4a"):
        old.unlink()
    run(["ffmpeg", "-v", "error", "-y", "-i", wav, "-c:a", "aac", "-b:a", "160k", "-f", "segment", "-segment_time", "120",
         "-reset_timestamps", "1", d / "试听-%02d.m4a"])

    want, pos = [], 0.0
    for a, b in segs:
        a, b = float(a / fps), float(b / fps)
        want += [(c[0], c[1] - a + pos) for c in chars if a <= (c[1] + c[2]) / 2 < b]
        pos += b - a
    mono = d / "剪后识别.wav"
    run(["ffmpeg", "-v", "error", "-y", "-i", wav, "-ac", "1", "-ar", "16000", mono])
    got = asr(mono, d)
    w = [(ch, t) for s, t in want for ch in s]
    g = [(ch, c[1]) for c in got for ch in c[0]]
    joints, pos = [], 0.0
    for a, b in segs[:-1]:
        pos += float((b - a) / fps); joints.append(pos)
    near = lambda t: any(abs(t - j) < 1.5 for j in joints)
    print(f"\n剪后核对（{len(joints)} 个接口；同音字不算错，只看接口前后 1.5 秒）")
    n = 0
    for op, i1, i2, j1, j2 in difflib.SequenceMatcher(None, [c for c, _ in w], [c for c, _ in g], autojunk=False).get_opcodes():
        if op == "equal":
            continue
        t = g[min(j1, len(g) - 1)][1] if g else 0
        if near(t):
            n += 1
            x, y = "".join(c for c, _ in w[i1:i2]), "".join(c for c, _ in g[j1:j2])
            print(f"  听一下  试听 {int(t // 60)}:{t % 60:04.1f}  应该是「{x or '（无）'}」，听成「{y or '（无，可能吃字了）'}」")
    print(f"接口附近有 {n} 处对不上" if n else "接口附近的字都对上了")
    print(f"试听：{d / '试听.m4a'}（每 2 分钟一段：试听-00.m4a…）\n下一步：用户听过点头，把他的原话填进剪辑表的「用户确认」，再跑 video")

def video(d):
    d, table, info, _ = load(d)
    if not table.get("用户确认", "").strip():
        sys.exit("剪辑表里「用户确认」是空的：先把 试听.m4a 给用户听，他点头了填上日期和原话，再渲染")
    if check(d):
        sys.exit("有刀不过，先改剪辑表")
    segs, fps = keeps(table, info)
    wav = splice(d, segs, fps)
    vf = d / "画面.txt"
    tree = lambda x: x[0] if len(x) == 1 else f"({tree(x[:len(x) // 2])}+{tree(x[len(x) // 2:])})"
    pick = tree([f"between(n,{a},{b - 1})" for a, b in segs])
    vf.write_text(f"fps={info['fps']}:start_time=0,select='{pick}',setpts=N/({info['fps']})/TB")
    c = info["color"]
    if c.get("color_transfer") in ("arib-std-b67", "smpte2084"):
        enc = ["-c:v", "hevc_videotoolbox", "-profile:v", "main10", "-pix_fmt", "p010le", "-q:v", "70", "-tag:v", "hvc1",
               "-color_primaries", c["color_primaries"], "-color_trc", c["color_transfer"], "-colorspace", c["color_space"]]
    else:
        enc = ["-c:v", "libx264", "-crf", "16", "-preset", "fast", "-pix_fmt", "yuv420p"]
    out = d / "初剪.mp4"
    run(["ffmpeg", "-v", "error", "-y", "-i", info["src"], "-i", wav, "-map", "0:v:0", "-map", "1:a:0", "-/vf", vf, *enc,
         "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", out])
    nf = int(run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-count_packets", "-show_entries", "stream=nb_read_packets", "-of", "csv=p=0", out]).decode().strip().strip(","))
    exp = sum(b - a for a, b in segs)
    ok = abs(nf - exp) <= 1
    print(f"{'过' if ok else '不过'}  画面 {nf} 帧，应该 {exp} 帧（差超过 1 帧就会对不上嘴）\n初剪：{out}")
    return 0 if ok else 1

if __name__ == "__main__":
    a = sys.argv[1:]
    if len(a) == 3 and a[0] == "prep":
        prep(a[1], a[2])
    elif len(a) == 2 and a[0] in ("check", "audio", "video"):
        sys.exit({"check": check, "audio": audio, "video": video}[a[0]](a[1]) and 1)
    else:
        sys.exit(USAGE)
