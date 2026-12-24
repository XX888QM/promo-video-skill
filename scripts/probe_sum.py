import collections, os, sys

rate = os.environ.get("QA_FPS", "30")
if rate not in ("24", "25", "30", "50", "60"):
    sys.exit("QA_FPS 只能是 24、25、30、50、60")
fps = int(rate)
minimum = float(sys.argv[2]) if len(sys.argv) > 2 else 0.3
runs=collections.defaultdict(list)
for l in open(sys.argv[1]):
    parts=l.rstrip("\n").split(" ",2)
    if len(parts)<3: continue
    f=int(parts[1])
    for item in parts[2].split(" | "):
        runs[item.rsplit("@",1)[0]].append(f)
res=[]
for txt,fs in runs.items():
    fs=sorted(set(fs)); s=p=fs[0]
    for f in fs[1:]+[None]:
        if f is None or f-p>6:
            res.append((s,p+3,txt))
            if f is not None: s=f
        if f is not None: p=f
for a,b,t in sorted(res):
    duration = (b - a) / fps
    if duration >= minimum:
        print(f"{a/fps:6.1f}-{b/fps:6.1f} ({duration:4.1f}s) {t}")
