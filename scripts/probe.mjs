import { createRequire } from "node:module";
const req = createRequire(process.cwd() + "/");
const { bundle } = req("@remotion/bundler");
const { renderFrames, selectComposition } = req("@remotion/renderer");
import fs from "node:fs"; import path from "node:path"; import os from "node:os";
const [entry, id, out, props = "{}"] = process.argv.slice(2);
if (!entry || !id || !out) { console.error("用法：node probe.mjs <entry.tsx> <合成名> <输出.txt> [props-json]"); process.exit(1); }
const serveUrl = await bundle({ entryPoint: path.resolve(entry) });
const inputProps = { ...JSON.parse(props), probe: true };
const composition = await selectComposition({ serveUrl, id, inputProps });
const lines = [];
await renderFrames({ serveUrl, composition, inputProps, imageFormat: "none", everyNthFrame: 3, scale: 0.25, concurrency: 12, chromiumOptions: { gl: "angle" },
  onBrowserLog: (l) => { if (l.text.startsWith("PROBE ")) lines.push(l.text); }, onStart: () => {}, onFrameUpdate: () => {}, outputDir: null });
if (fs.realpathSync(serveUrl).startsWith(fs.realpathSync(os.tmpdir()))) fs.rmSync(serveUrl, { recursive: true, force: true });
fs.writeFileSync(out, lines.sort((a, b) => +a.split(" ")[1] - +b.split(" ")[1]).join("\n"));
console.log("有问题的帧数", lines.length, "→", out);
