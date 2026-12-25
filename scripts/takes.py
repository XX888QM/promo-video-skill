import argparse
import difflib
import hashlib
import json
import math
import os
import tempfile
import wave
from pathlib import Path

import numpy as np

import koubo_cut as cut


def write(path, obj):
    with path.open("x", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)


def stamp(src):
    st = src.stat()
    return [str(src), st.st_size, st.st_mtime_ns]


def probe(src):
    data = json.loads(cut.run(["ffprobe", "-v", "error", "-show_entries",
        "stream=codec_type,width,height,duration,color_transfer:format=duration", "-of", "json", src]))
    v = next((s for s in data["streams"] if s["codec_type"] == "video"), None)
    if not v:
        raise ValueError(f"无画面 {src}")
    dur = float(v.get("duration") or data["format"]["duration"])
    if not math.isfinite(dur) or dur <= 0:
        raise ValueError(f"时长异常 {src}")
    return dur, v.get("color_transfer"), any(s["codec_type"] == "audio" for s in data["streams"])


def candidates(sources):
    rows, index = [], {}
    for key, src in sources.items():
        for part in cut.phrases(src["逐字"]):
            line = "".join(w[0] for w in part)
            row = {"素材": key, "原片秒": [part[0][1], part[-1][2]], "台词": line}
            if len(line) >= 4:
                pairs = set(zip(line, line[1:]))
                ids = {i for pair in pairs for i in index.get(pair, [])}
                hits = []
                for i in ids:
                    prev = rows[i]
                    text = prev["台词"]
                    if prev["素材"] == key or min(len(text), len(line)) < .70 * max(len(text), len(line)):
                        continue
                    ratio = difflib.SequenceMatcher(None, text, line, autojunk=False).ratio()
                    if ratio >= .8:
                        hits.append((ratio, i))
                if hits:
                    row["疑似同句行号"] = [i + 1 for _, i in sorted(hits, reverse=True)[:5]]
                for pair in pairs:
                    index.setdefault(pair, []).append(len(rows))
            rows.append(row)
    return rows


def prep(d, clips, broll):
    files = [(Path(p).resolve(strict=True), True) for p in clips]
    files += [(Path(p).resolve(strict=True), False) for p in broll]
    if not files or len({p for p, _ in files}) != len(files):
        raise ValueError("需要不重复的原片路径")
    d.mkdir(parents=True, exist_ok=True)
    table = d / "剪辑表.json"
    if table.exists():
        raise ValueError("保留已有剪辑表，请使用新目录")
    sources = {}
    for i, (src, speech) in enumerate(files, 1):
        key = f"S{i:03}"
        state = stamp(src)
        sub = d / key
        cache = sub / "素材.json"
        if sub.exists():
            if not cache.is_file():
                raise ValueError(f"未完成或目录冲突 {sub}，请换新目录")
            info = json.loads(cache.read_text())
            if info["原片"] != state or info["口播"] != speech:
                raise ValueError(f"素材顺序、类型或版本已变 {key}，请换新目录")
        else:
            dur, color, audio = probe(src)
            info = {"原片": state, "时长": dur, "色彩": color, "口播": speech, "有声轨": audio, "逐字": []}
            with tempfile.TemporaryDirectory(dir=d) as tmp:
                work = Path(tmp) / key
                work.mkdir()
                if speech and audio:
                    wav = work / "识别用.wav"
                    cut.run(["ffmpeg", "-v", "error", "-i", src, "-map", "0:a:0", "-af",
                             "aresample=async=1:first_pts=0", "-ac", 1, "-ar", 16000, wav])
                    info["逐字"] = cut.asr(wav, work)
                if stamp(src) != state:
                    raise ValueError(f"分析时原片被修改 {src}")
                write(work / "素材.json", info)
                work.rename(sub)
        sources[key] = info
        print(key, src.name, f"{info['时长']:.2f} 秒", f"{len(info['逐字'])} 项" if info["逐字"] else "无转写，需看片判断")
    write(table, {"素材": {k: s["原片"] for k, s in sources.items()}, "候选": candidates(sources),
                  "片段": [], "用户确认": ""})
    print(table)


def grade(src, start, duration):
    raw = cut.run(["ffmpeg", "-v", "error", "-ss", start, "-t", duration, "-i", src,
                   "-vf", f"fps={8 / duration}:start_time=0:round=up,scale=96:54:out_range=full,format=yuv444p",
                   "-frames:v", 8, "-f", "rawvideo", "-"])
    if not raw:
        raise ValueError(f"片段没有可分析的画面 {src} {start}")
    frames = np.frombuffer(raw, np.uint8).reshape(-1, 3, 54, 96).astype(float)
    y = frames[:, 0] / 255
    lum = y.mean()
    contrast = y.std(axis=(1, 2)).mean()
    sat = np.hypot(frames[:, 1] - 128, frames[:, 2] - 128).mean() / 128
    b = np.clip((.37 - lum) * .25, 0, .055) if .07 < lum < .37 else 0
    c = np.clip((.18 - contrast) * .5, 0, .055) if .04 < contrast and lum > .18 else 0
    s = np.clip((.18 - sat) * .6, 0, .065) if sat > .025 else 0
    return [round(float(x), 4) for x in (lum, contrast, sat)], [round(float(x), 4) for x in (b, 1 + c, 1 + s)]


def number(value):
    return type(value) in (int, float) and math.isfinite(value)


def timeline(d, table):
    segments = table["片段"]
    if not isinstance(segments, list) or not segments:
        raise ValueError("请读稿并核对画面，先填写片段")
    result, offset = [], 0
    voice_key = None
    for row in segments:
        key = row["素材"]
        if key not in table["素材"] or not key.startswith("S") or not key[1:].isdigit():
            raise ValueError("未知素材")
        info = json.loads((d / key / "素材.json").read_text())
        src = Path(info["原片"][0])
        if stamp(src) != info["原片"] or table["素材"][key] != info["原片"]:
            raise ValueError(f"{key} 原片已变，重新分析")
        a, b = row["原片秒"]
        if not number(a) or not number(b) or not 0 <= a < b <= info["时长"]:
            raise ValueError(f"{key} 原片秒数越界")
        if not isinstance(row.get("理由"), str) or not row["理由"].strip():
            raise ValueError(f"{key} 缺选段理由")
        if info["色彩"] in ("arib-std-b67", "smpte2084"):
            raise ValueError(f"{key} 是 HDR，请使用单独转换好的 SDR 副本")
        first, last = round(a * 30), round(b * 30)
        if last <= first:
            raise ValueError(f"{key} 不足一帧")
        a, b = first / 30, last / 30
        sound = info["有声轨"] and info["口播"]
        if sound:
            if key != voice_key:
                voice = cut.Voice(d / key / "识别用.wav")
                voice_key = key
            for t in (a, b):
                if 0 < t < info["时长"] - 1/60 and (voice.on(t - .06, t + .06) or
                        any(x < t < y for _, x, y in info["逐字"])):
                    raise ValueError(f"{key} {t:.3f} 秒切到人声，附近静音点 {voice.quiet_near(t)}")
        if row.get("字幕") is not None and not isinstance(row["字幕"], str):
            raise ValueError(f"{key} 字幕必须是文本")
        stats, eq = grade(src, a, b - a)
        mode = row.get("调色", "原色")
        if mode == "原色":
            eq = [0, 1, 1]
        elif mode != "自动":
            raise ValueError(f"{key} 调色只选原色或自动")
        words = [[word, round(offset / 30 + x - a, 3), round(offset / 30 + y - a, 3)]
                 for word, x, y in info["逐字"] if a <= x < y <= b]
        result.append({"素材": key, "原片": str(src), "原片起帧": first, "起帧": offset,
                       "帧数": last - first, "原声": sound, "字幕": row.get("字幕", None),
                       "成片逐字秒": words, "亮度对比度饱和度": stats, "eq": eq, "理由": row["理由"]})
        offset += last - first
    return result


def audition(rows, out):
    with wave.open(str(out), "wb") as audio:
        audio.setparams((2, 2, cut.SR, 0, "NONE", "NONE"))
        for row in rows:
            start = row["原片起帧"] / 30
            duration = row["帧数"] / 30
            src = ["-ss", start, "-i", row["原片"], "-map", "0:a:0"] if row["原声"] else [
                "-f", "lavfi", "-i", "anullsrc=r=48000:cl=stereo"]
            fade = min(cut.FADE, duration / 2)
            af = (f"aresample={cut.SR}:async=1:first_pts=0,apad,atrim=end_sample={row['帧数'] * (cut.SR // 30)},"
                  f"afade=t=in:d={fade},afade=t=out:st={duration-fade}:d={fade}")
            pcm = cut.run(["ffmpeg", "-v", "error", *src, "-af", af, "-ac", 2, "-f", "s16le", "-"])
            if len(pcm) != row["帧数"] * (cut.SR // 30) * 4:
                raise ValueError("试听长度与时间线不符")
            audio.writeframes(pcm)


def preview(rows, audio, tmp, portrait):
    w, h = (720, 1280) if portrait else (1280, 720)
    listing = tmp / "clips.txt"
    with listing.open("x") as f:
        for i, row in enumerate(rows):
            n = row["帧数"]
            b, c, s = row["eq"]
            vf = (f"fps=30:start_time=0,scale={w}:{h}:force_original_aspect_ratio=decrease:force_divisible_by=2:reset_sar=1,"
                  f"eq=brightness={b}:contrast={c}:saturation={s},pad={w}:{h}:(ow-iw)/2:(oh-ih)/2")
            clip = tmp / f"{i}.mp4"
            cut.run(["ffmpeg", "-v", "error", "-ss", row["原片起帧"] / 30, "-i", row["原片"], "-an",
                     "-vf", vf, "-frames:v", n, "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "veryfast", clip])
            actual = cut.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries",
                              "stream=nb_frames", "-of", "csv=p=0", clip])
            if int(actual) != n:
                raise ValueError(f"{row['素材']} 帧数不足，复核原片出点")
            f.write(f"file {i}.mp4\n")
    cut.run(["ffmpeg", "-v", "error", "-f", "concat", "-i", listing, "-i", audio, "-c:v", "copy",
             "-c:a", "aac", "-movflags", "+faststart", tmp / "初剪.mp4"])


def fingerprint(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def unchanged(d, table, rows):
    if json.loads((d / "剪辑表.json").read_text()) != table:
        raise ValueError("处理时剪辑表已变")
    for key in {row["素材"] for row in rows}:
        state = table["素材"][key]
        if stamp(Path(state[0])) != state:
            raise ValueError(f"{key} 处理时原片已变")


def build(d, version, render, portrait=False):
    if not version.isalnum():
        raise ValueError("版号仅限字母、汉字和数字")
    table = json.loads((d / "剪辑表.json").read_text())
    target = d / version
    plan = target / "时间线.json"
    audio = target / "试听.wav"
    approval = table["用户确认"]
    if render:
        if not isinstance(approval, str) or not approval.startswith(version + " ") or not approval[len(version):].strip():
            raise ValueError("需要用户确认，填写对应版号、空格、日期和原话")
    elif approval:
        raise ValueError("生成试听前请清空用户确认")
    elif target.exists():
        raise ValueError("保留已有试听，请用新版本号")
    rows = timeline(d, table)
    with tempfile.TemporaryDirectory(dir=d) as tmp:
        work = Path(tmp)
        if render:
            saved = json.loads(plan.read_text())
            if saved["试听校验"] != fingerprint(audio):
                raise ValueError("试听文件已变，重新试听确认")
            if saved["片段"] != rows:
                raise ValueError("剪辑表已变，重新试听确认")
            if (target / "初剪.mp4").exists():
                raise ValueError("保留原初剪，请换版号")
            preview(rows, audio, work, portrait)
            unchanged(d, table, rows)
            if saved["试听校验"] != fingerprint(audio):
                raise ValueError("试听文件已变，重新试听确认")
            os.link(work / "初剪.mp4", target / "初剪.mp4")
        else:
            work = work / version
            work.mkdir()
            audition(rows, work / "试听.wav")
            write(work / "时间线.json", {"帧率": 30, "片段": rows, "试听校验": fingerprint(work / "试听.wav")})
            unchanged(d, table, rows)
            work.rename(target)
    print(target / ("初剪.mp4" if render else "试听.wav"))


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="cmd", required=True)
    for name in ("prep", "audio", "video"):
        cmd = commands.add_parser(name)
        cmd.add_argument("folder", type=Path)
        if name == "prep":
            cmd.add_argument("clips", nargs="*")
            cmd.add_argument("--broll", nargs="+", default=[])
        else:
            cmd.add_argument("version")
            if name == "video":
                cmd.add_argument("--portrait", action="store_true")
    args = parser.parse_args()
    if args.cmd == "prep":
        prep(args.folder, args.clips, args.broll)
    else:
        build(args.folder, args.version, args.cmd == "video", getattr(args, "portrait", False))


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, KeyError, TypeError) as exc:
        raise SystemExit(f"多素材剪辑失败 {exc}") from exc
