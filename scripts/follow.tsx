import React from "react";
import { Img } from "remotion";
const cl = (x: number) => Math.max(0, Math.min(1, x));
const eo = (x: number) => 1 - Math.pow(1 - cl(x), 3);
const RED = "#FE2C55";
export const FollowAvatar: React.FC<{ t: number; inAt: number; tapAt: number; cx: number; cy: number; d?: number; logo: string; from?: number }> = ({ t, inAt, tapAt, cx, cy, d = 150, logo, from = 1.35 }) => {
  if (t < inAt) return null;
  const u = cl((t - inAt) / 0.55);
  const pop = from < 1 ? 1 + 2.2 * Math.pow(u - 1, 3) + 1.2 * Math.pow(u - 1, 2) : eo(u);
  const k = t - tapAt;
  const press = k > 0 && k < 0.3 ? Math.sin((k / 0.3) * Math.PI) : 0;
  const rot = eo(k / 0.22) * 135;
  const shrink = 1 - eo((k - 0.2) / 0.16);
  const tick = eo((k - 0.4) / 0.3);
  const bump = k > 0.38 && k < 0.75 ? Math.sin(((k - 0.38) / 0.37) * Math.PI) : 0;
  const ring = cl((k - 0.38) / 0.7);
  const br = d * 0.18;
  return (
    <div style={{ position: "absolute", left: cx - d / 2, top: cy - d / 2, width: d, height: d, opacity: cl((t - inAt) / 0.15), transform: `scale(${(from + (1 - from) * pop) * (1 - 0.06 * press)})` }}>
      {ring > 0 && ring < 1 ? <div style={{ position: "absolute", left: -d * 0.3 * ring, top: -d * 0.3 * ring, width: d * (1 + 0.6 * ring), height: d * (1 + 0.6 * ring), borderRadius: "50%", border: `${5 * (1 - ring)}px solid ${RED}`, opacity: 1 - ring, boxSizing: "border-box" }} /> : null}
      <div style={{ position: "absolute", inset: 0, borderRadius: "50%", background: "#fff", border: "5px solid #fff", boxSizing: "border-box", overflow: "hidden", boxShadow: "0 10px 30px rgba(0,0,0,0.45)" }}>
        <Img src={logo} style={{ width: "100%", height: "100%", objectFit: "contain" }} />
      </div>
      <div style={{ position: "absolute", left: d / 2 - br, top: d - br, width: br * 2, height: br * 2, borderRadius: "50%", background: RED, border: "3px solid #fff", boxSizing: "border-box", transform: `scale(${1 + 0.28 * bump - 0.1 * press})`, boxShadow: "0 4px 12px rgba(254,44,85,0.5)" }}>
        <svg width="100%" height="100%" viewBox="0 0 48 48" style={{ position: "absolute", inset: 0 }}>
          {k < 0.4 ? (
            <g transform={`rotate(${Math.max(0, rot)} 24 24) translate(24 24) scale(${k < 0.2 ? 1 : Math.max(0.12, shrink)}) translate(-24 -24)`}>
              <path d="M24 13 V35 M13 24 H35" stroke="#fff" strokeWidth={5} strokeLinecap="round" fill="none" />
            </g>
          ) : (
            <path d="M14 25 L21.5 32 L35 17" stroke="#fff" strokeWidth={5} strokeLinecap="round" strokeLinejoin="round" fill="none" pathLength={1} strokeDasharray={1} strokeDashoffset={1 - tick} />
          )}
        </svg>
      </div>
    </div>
  );
};
