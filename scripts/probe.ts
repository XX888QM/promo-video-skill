import React from "react";
import { getInputProps } from "remotion";
export const PROBE = !!(getInputProps() as { probe?: boolean }).probe;
export const useCutProbe = (frame: number, W: number, H: number) => {
  React.useLayoutEffect(() => {
    if (!PROBE) return;
    type R = { l: number; t: number; r: number; b: number };
    const inter = (x: R, y: R): R => ({ l: Math.max(x.l, y.l), t: Math.max(x.t, y.t), r: Math.min(x.r, y.r), b: Math.min(x.b, y.b) });
    const ok = (x: R) => x.r - x.l > 2 && x.b - x.t > 2;
    const rr = (d: DOMRect): R => ({ l: d.left, t: d.top, r: d.right, b: d.bottom });
    const clipVis = (el: Element, box: R): { box: R; o: number } => {
      let o = 1;
      for (let e: Element | null = el; e; e = e.parentElement) {
        const cs = getComputedStyle(e);
        if (cs.display === "none" || cs.visibility === "hidden") return { box, o: 0 };
        o *= +cs.opacity;
        if (e !== el && cs.overflow !== "visible") {
          const c = rr(e.getBoundingClientRect());
          if (!(c.l <= 1 && c.t <= 1 && c.r >= W - 1 && c.b >= H - 1)) box = inter(box, c);
        }
      }
      return { box, o };
    };
    const force = document.createElement("style"); force.textContent = "*{pointer-events:auto !important}"; document.head.appendChild(force);
    const V: R = { l: 0, t: 0, r: W, b: H };
    const out: string[] = [];
    const check = (el: Element, raw: R, name: string) => {
      const { box, o } = clipVis(el, raw);
      if (o < 0.1 || !ok(box) || !ok(inter(box, V))) return;
      if (box.l < -2 || box.r > W + 2 || box.t < -2 || box.b > H + 2) out.push(`${name}@${Math.round(box.l)},${Math.round(box.t)},${Math.round(box.r)},${Math.round(box.b)}`);
    };
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const txt = (n.textContent || "").trim(); if (!txt || !n.parentElement) continue;
      const r = document.createRange(); r.selectNodeContents(n);
      check(n.parentElement, rr(r.getBoundingClientRect()), txt.slice(0, 16));
    }
    document.querySelectorAll("div,img,svg").forEach((el) => {
      const d = el.getBoundingClientRect(); if (d.width < 120 || d.height < 60 || d.width > W * 1.3 || d.height > H * 1.3) return;
      const cs = getComputedStyle(el);
      const solid = el.tagName === "IMG" || (cs.backgroundColor !== "rgba(0, 0, 0, 0)" && cs.backgroundColor !== "transparent") || parseFloat(cs.borderTopWidth) > 0;
      if (!solid) return;
      const label = (el.textContent || "").trim().slice(0, 10) || el.tagName;
      check(el, rr(d), "[卡]" + label);
    });

    const painted = (e: Element) => {
      if (e instanceof SVGElement) return e.tagName !== "svg" && e.tagName !== "g" && e.tagName !== "defs";
      if (e.tagName === "IMG" || e.tagName === "CANVAS" || e.tagName === "VIDEO") return true;
      const cs = getComputedStyle(e);
      const m = cs.backgroundColor.match(/rgba?\(([^)]+)\)/); const alpha = m ? (m[1].split(",").length > 3 ? parseFloat(m[1].split(",")[3]) : 1) : 0;
      if (alpha >= 0.6 || /url\(/.test(cs.backgroundImage) || parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderLeftWidth) > 0) return true;
      for (const c of Array.from(e.childNodes)) if (c.nodeType === 3 && (c.textContent || "").trim()) return true;
      return false;
    };
    const topPainted = (x: number, y: number, host: Element): Element | null => {
      for (const e of document.elementsFromPoint(x, y)) {
        if (e === host || host.contains(e) || e.contains(host)) return e;
        if (painted(e)) return e;
      }
      return null;
    };
    const walker2 = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker2.nextNode(); n; n = walker2.nextNode()) {
      const txt = (n.textContent || "").trim(); const host = n.parentElement; if (!txt || !host) continue;
      const r = document.createRange(); r.selectNodeContents(n); const d = r.getBoundingClientRect();
      if (d.width < 6 || d.height < 6) continue;
      const { box, o } = clipVis(host, rr(d)); if (o < 0.25 || !ok(inter(box, V))) continue;
      const ys = (box.t + box.b) / 2, xs = [box.l + (box.r - box.l) * 0.15, (box.l + box.r) / 2, box.l + (box.r - box.l) * 0.85];
      let hidden = 0;
      for (const x of xs) {
        if (x < 0 || x > W || ys < 0 || ys > H) continue;
        const top = topPainted(x, ys, host);
        if (!top || top === host || host.contains(top) || top.contains(host)) continue;
        if ((top.textContent || "").trim() === txt) continue;
        if (clipVis(top, rr(top.getBoundingClientRect())).o > 0.3) hidden++;
      }
      if (hidden >= 2) { const tp = topPainted((box.l + box.r) / 2, ys, host); out.push(`[挡]${txt.slice(0, 12)}<${(tp?.textContent || "").trim().slice(0, 8) || tp?.tagName || "图形"}@${Math.round(box.l)},${Math.round(box.t)}`); }
    }
    force.remove();
    if (out.length) console.log("PROBE " + frame + " " + out.join(" | "));
  }, [frame]);
};

