import json, subprocess, sys, tempfile
from pathlib import Path
import numpy as np
sys.path.insert(0, str(Path(__file__).parent))
import koubo_cut as k

with tempfile.TemporaryDirectory() as t:
    t = Path(t); dur = 400
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", f"color=black:s=320x180:r=30000/1001:d={dur}",
                    "-f", "lavfi", "-i", f"aevalsrc='0.5*sin(2*PI*1000*t)*lt(mod(t,2),0.1)':s=48000:d={dur}",
                    "-vf", "drawbox=color=white:t=fill:enable='lt(mod(t,2),0.1)'", "-c:v", "libx264", "-preset", "ultrafast",
                    "-pix_fmt", "yuv420p", "-c:a", "aac", t / "a.mp4"], check=True)
    d = t / "w"; d.mkdir()
    v, real = k.probe(t / "a.mp4")
    (d / "info.json").write_text(json.dumps({"src": str(t / "a.mp4"), "fps": v["r_frame_rate"], "dur": real, "color": v}))
    (d / "逐字.json").write_text("[]")
    k.run(["ffmpeg", "-v", "error", "-y", "-i", t / "a.mp4", "-ac", "2", "-ar", "48000", d / "原声.wav"])
    k.run(["ffmpeg", "-v", "error", "-y", "-i", t / "a.mp4", "-ac", "1", "-ar", "16000", d / "识别用.wav"])
    drops = [[0.4 + i * 0.777, 0.4 + i * 0.777 + 0.137, "x"] for i in range(500)]
    drops = [x for x in drops if (x[0] % 2) > 0.3 and (x[1] % 2) > 0.3 and (x[1] % 2) < 1.8 and x[0] % 2 < x[1] % 2]
    put = lambda **kw: (d / "剪辑表.json").write_text(json.dumps({"删": drops, "压停顿": [], "用户确认": "", **kw}))

    put()
    try:
        k.video(d); raise AssertionError("没确认也让渲染了")
    except SystemExit as e:
        assert "用户确认" in str(e)
    put(用户确认="自检")
    assert k.video(d) == 0

    raw = np.frombuffer(k.run(["ffmpeg", "-v", "error", "-i", d / "初剪.mp4", "-vf", "scale=1:1", "-f", "rawvideo", "-pix_fmt", "gray", "-"]), np.uint8)
    flash = np.where(np.diff((raw > 128).astype(int)) == 1)[0] + 1
    wav = np.abs(np.frombuffer(k.run(["ffmpeg", "-v", "error", "-i", d / "初剪.mp4", "-ac", "1", "-ar", "48000", "-f", "s16le", "-"]), np.int16).astype(float)) / 32768
    lv = wav[: len(wav) // 480 * 480].reshape(-1, 480).max(1)
    beep = np.where(np.diff((lv > 0.1).astype(int)) == 1)[0] + 1
    ft, bt = flash * 1001 / 30000, beep * 0.01
    off = [min(abs(bt - x)) for x in ft]
    print(f"{len(drops)} 刀，{len(ft)} 次闪，声画最多差 {max(off) * 1000:.0f} 毫秒")
    assert len(ft) > 50 and max(off) < 0.05, "声画错位"

    drops = [[3.95, 4.05, "切在哔声上"]]; put()
    assert k.check(d) >= 1, "切在声音上没拦住"
print("koubo_cut 自检通过")
