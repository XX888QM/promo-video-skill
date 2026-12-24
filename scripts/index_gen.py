import os, sys, time, torch
sys.path.insert(0, ".")
from indextts.infer_v2_5 import IndexTTS2
lines, out = sys.argv[1], sys.argv[2]; seed = int(sys.argv[3]) if len(sys.argv) > 3 else 11
REF = os.environ.get("VO_REF", os.path.expanduser("~/promo-video/配音/声音库/参考.wav"))
STYLE = {}
if os.environ.get("VO_EMO"): STYLE.update(emo_vector=[float(x) for x in os.environ["VO_EMO"].split(",")], emo_alpha=float(os.environ.get("VO_EMO_ALPHA", "0.8")))
if os.environ.get("VO_DUR"): STYLE["duration_factor"] = float(os.environ["VO_DUR"])
assert "emo_vector" not in STYLE or len(STYLE["emo_vector"]) == 8, "VO_EMO 要 8 个数"
todo = [l.rstrip("\n").split("|", 1) for l in open(lines) if "|" in l]
todo = [(i, t) for i, t in todo if not (os.path.exists(f"{out}/{i}.wav") and os.path.getsize(f"{out}/{i}.wav") > 0)]
if todo:
    os.makedirs(out, exist_ok=True)
    tts = IndexTTS2(cfg_path="checkpoints/config.yaml", model_dir="checkpoints", use_bf16=False)
    for i, text in todo:
        torch.manual_seed(seed); t0 = time.time()
        tts.infer(spk_audio_prompt=REF, text=text, output_path=f"{out}/{i}.wav", lang="ZH", verbose=False, **STYLE)
        print(f"gen {i} {time.time() - t0:.0f}s", flush=True)
print("GEN-DONE", flush=True)
