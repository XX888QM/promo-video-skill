import json
import tempfile
import unittest
import wave
from pathlib import Path
from unittest.mock import patch

import takes


class TakesTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        self.d = self.base / "剪辑"
        self.table = self.d / "剪辑表.json"
        self.src = self.base / "a.mp4"
        self.other = self.base / "b.mp4"
        self.silent = self.base / "空镜.mp4"
        takes.cut.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "testsrc2=s=160x90:r=30:d=2",
                       "-f", "lavfi", "-i", "sine=d=0.5,adelay=500,apad", "-t", 2, "-c:v", "libx264", self.src])
        self.other.write_bytes(self.src.read_bytes())
        takes.cut.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=gray:s=90x160:r=24:d=1", self.silent])

    def save(self):
        self.table.write_text(json.dumps(self.data, ensure_ascii=False))

    def prepare(self):
        with patch.object(takes.cut, "asr", return_value=[["今天出发", .5, 1]]) as transcribe:
            takes.prep(self.d, [self.src, self.other], [self.silent])
        self.assertEqual(transcribe.call_count, 2)
        self.data = json.loads(self.table.read_text())
        self.assertEqual(self.data["候选"][1]["疑似同句行号"], [1])
        self.assertEqual(self.data["片段"], [])
        self.data["片段"] = [{"素材": "S003", "原片秒": [0, 1], "理由": "空镜"},
                            {"素材": "S002", "原片秒": [.2, 1.8], "理由": "重录", "调色": "自动"}]
        self.save()

    def test_sequence(self):
        self.prepare()
        with self.assertRaisesRegex(ValueError, "已有剪辑表"):
            takes.prep(self.d, [self.src], [])
        takes.build(self.d, "v1", False)
        out = self.d / "v1"
        plan = json.loads((out / "时间线.json").read_text())["片段"]
        self.assertEqual(plan[1]["成片逐字秒"], [["今天出发", 1.3, 1.8]])
        self.assertEqual(plan[0]["eq"], [0, 1, 1])
        with wave.open(str(out / "试听.wav")) as f:
            self.assertEqual(f.getnframes(), 124800)
        with self.assertRaisesRegex(ValueError, "用户确认"):
            takes.build(self.d, "v1", True)
        self.data["用户确认"] = "v1 自检"
        self.save()
        with self.assertRaisesRegex(ValueError, "清空"):
            takes.build(self.d, "v2", False)
        takes.build(self.d, "v1", True, True)
        v = json.loads(takes.cut.run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", out / "初剪.mp4"]))["streams"]
        self.assertEqual((v[0]["width"], v[0]["height"], int(v[0]["nb_frames"])), (720, 1280, 78))
        self.assertLess(abs(float(v[0]["duration"]) - float(v[1]["duration"])), .034)
        with self.assertRaisesRegex(ValueError, "保留原初剪"):
            takes.build(self.d, "v1", True)

    def test_invalid(self):
        self.prepare()
        for span in ([1, 0], [-.1, 1], [0, 2.1], [.6, 1.9], [0, float("nan")]):
            self.data["片段"][1]["原片秒"] = span
            with self.assertRaises(ValueError):
                takes.timeline(self.d, self.data)
        self.other.touch()
        with self.assertRaisesRegex(ValueError, "原片已变"):
            takes.timeline(self.d, self.data)

    def test_stale(self):
        self.prepare()
        takes.build(self.d, "v1", False)
        self.data["用户确认"] = "v1 自检"
        self.data["片段"].reverse()
        self.save()
        with self.assertRaisesRegex(ValueError, "剪辑表已变"):
            takes.build(self.d, "v1", True)
        self.data["片段"].reverse()
        self.save()
        audio = self.d / "v1/试听.wav"
        old = audio.read_bytes()
        audio.write_bytes(old[:-20])
        with self.assertRaisesRegex(ValueError, "试听文件已变"):
            takes.build(self.d, "v1", True)
        audio.write_bytes(old)
        with patch.object(takes, "preview", side_effect=lambda *args: self.other.touch()):
            with self.assertRaisesRegex(ValueError, "处理时原片已变"):
                takes.build(self.d, "v1", True)
        self.assertFalse((self.d / "v1/初剪.mp4").exists())


if __name__ == "__main__":
    unittest.main()
