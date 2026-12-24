#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import * as X from './lib/synth.mjs';

const [out, seedArg = '1'] = process.argv.slice(2);
if (!out) { console.error('用法：node sfx_synth.mjs <输出目录> [种子]'); process.exit(2); }
const seed = Number(seedArg) * 1000;
fs.mkdirSync(out, { recursive: true });

const save = (name, snd) => {
  let { L, R } = snd instanceof Float32Array ? { L: snd, R: Float32Array.from(snd) } : snd;
  let m = 0; for (let i = 0; i < L.length; i++) m = Math.max(m, Math.abs(L[i]), Math.abs(R[i]));
  if (!m) throw new Error(`${name} 合成出来是静音`);
  const g = Math.pow(10, -6 / 20) / m; X.mul(L, g); X.mul(R, g);
  X.writeWav(path.join(out, `${name}.wav`), L, R);
};

[[0.45, 1], [0.6, 2], [0.9, 3]].forEach(([d, k]) => save(`syn-whoosh-${k}`, X.whoosh(d, { seed: seed + 41 + k })));
save('syn-swipe-up', X.swipe(0.22, { up: true, seed: seed + 71 }));
save('syn-swipe-down', X.swipe(0.22, { up: false, seed: seed + 72 }));
save('syn-impact', X.impact({ seed: seed + 51 }));
save('syn-boom', X.boom({ seed: seed + 52 }));
save('syn-riser', X.riser(1.6, { seed: seed + 31 }));
save('syn-downlifter', X.downlifter(1.2, { seed: seed + 33 }));
save('syn-tick', X.tick());
save('syn-click', X.click({ seed: seed + 61 }));
['C6', 'D6', 'E6', 'G6', 'A6', 'C7', 'D7', 'E7'].forEach((n, i) => save(`syn-pop-${i + 1}`, X.pop(n)));
save('syn-shimmer', X.shimmer(1.5, { seed: seed + 91 }));
save('syn-glitch', X.glitch(0.25, { seed: seed + 81 }));
console.log(`合成音效 ${fs.readdirSync(out).filter(f => f.startsWith('syn-')).length} 个 → ${out}`);
