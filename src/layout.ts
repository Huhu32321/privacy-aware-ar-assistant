/**
 * Context-aware layout for the assistant's answer panel (branch adaptive-layout).
 *
 * Each frame: context (people in view, wearer motion, gaze point) -> a level of detail and a panel
 * placement chosen by minimising a weighted cost over a fixed set of candidate slots, in the spirit
 * of optimisation-based MR UI adaptation (Lindlbauer, Feit & Hilliges, UIST 2019), at toy scale.
 * Pure functions, no DOM, so the rules can be tested and explained.
 *
 * Coordinates are normalised to the camera frame (0..1). Weights and thresholds are hand-set
 * defaults, not fitted to data; WEIGHTS is exported so the UI can show them.
 */
import type { Box } from "./detect.ts";

export type Lod = "full" | "brief" | "glance";
export interface Rect { x: number; y: number; w: number; h: number }
export interface LayoutContext {
  faces: Rect[]; // normalised
  people: Rect[]; // normalised person (body) boxes
  motion: number; // 0 = still, 1 = clearly walking
  gaze: { x: number; y: number }; // normalised; head gaze = centre of view when there is no eye tracking
}
export interface Layout {
  lod: Lod;
  slot: string;
  rect: Rect;
  cost: number;
  terms: Record<string, number>; // cost terms of the chosen slot (for the explanation)
  reasons: string[];
}

export const WEIGHTS = {
  coverFace: 6, // covering a face: socially worst, and hides the person the wearer is talking to
  coverPerson: 1.5, // covering a body
  coverGaze: 4, // panel on top of what the wearer is looking at
  gazeDistance: 1, // panel far from the gaze point needs a long glance away
  centreWhileMoving: 5, // panel in the walking path while moving
  switchPenalty: 0.35, // hysteresis: a new slot must beat the current one by this much
};
export const WALKING = 0.5; // motion above this counts as walking
const MIN_DWELL_MS = 1200;

/** Panel size per level of detail, as a fraction of the frame. */
export const SIZE: Record<Lod, { w: number; h: number }> = {
  full: { w: 0.46, h: 0.3 },
  brief: { w: 0.4, h: 0.17 },
  glance: { w: 0.28, h: 0.1 },
};

const SLOTS: Record<string, { cx: number; cy: number }> = {
  "top-left": { cx: 0.25, cy: 0.14 },
  "top-right": { cx: 0.75, cy: 0.14 },
  "bottom-left": { cx: 0.25, cy: 0.84 },
  "bottom-right": { cx: 0.75, cy: 0.84 },
  "bottom-centre": { cx: 0.5, cy: 0.84 },
  "left": { cx: 0.2, cy: 0.5 },
  "right": { cx: 0.8, cy: 0.5 },
  "centre": { cx: 0.5, cy: 0.5 },
};

export function normalise(b: Box, W: number, H: number): Rect {
  return { x: b.x / W, y: b.y / H, w: b.w / W, h: b.h / H };
}

function overlap(a: Rect, b: Rect): number {
  const w = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const h = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  return w * h;
}

/** Level of detail from attention demand: walking leaves only a glance, company leaves a short read. */
export function chooseLod(c: LayoutContext): { lod: Lod; why: string } {
  const n = Math.max(c.faces.length, c.people.length);
  if (c.motion >= WALKING) return { lod: "glance", why: "walking → glance (a few words)" };
  if (n >= 2) return { lod: "brief", why: `${n} people in view → brief (one sentence)` };
  if (n === 1) return { lod: "brief", why: "someone in view → brief (one sentence)" };
  return { lod: "full", why: "alone and still → full answer" };
}

function rectFor(slot: string, lod: Lod): Rect {
  const s = SIZE[lod], p = SLOTS[slot];
  const x = Math.min(1 - s.w - 0.02, Math.max(0.02, p.cx - s.w / 2));
  const y = Math.min(1 - s.h - 0.02, Math.max(0.02, p.cy - s.h / 2));
  return { x, y, w: s.w, h: s.h };
}

function slotCost(r: Rect, c: LayoutContext): Record<string, number> {
  const area = r.w * r.h;
  const face = c.faces.reduce((s, f) => s + overlap(r, f) / Math.max(1e-6, Math.min(area, f.w * f.h)), 0);
  const person = c.people.reduce((s, p) => s + overlap(r, p) / area, 0);
  const g = { x: c.gaze.x - 0.04, y: c.gaze.y - 0.04, w: 0.08, h: 0.08 };
  const coverGaze = overlap(r, g) / (g.w * g.h);
  const dx = r.x + r.w / 2 - c.gaze.x, dy = r.y + r.h / 2 - c.gaze.y;
  const dist = Math.hypot(dx, dy);
  const centre = { x: 0.3, y: 0.25, w: 0.4, h: 0.5 }; // the walking path
  const inPath = (overlap(r, centre) / area) * Math.max(0, Math.min(1, c.motion / WALKING));
  return {
    coverFace: WEIGHTS.coverFace * Math.min(1, face),
    coverPerson: WEIGHTS.coverPerson * Math.min(1, person),
    coverGaze: WEIGHTS.coverGaze * Math.min(1, coverGaze),
    gazeDistance: WEIGHTS.gazeDistance * dist,
    centreWhileMoving: WEIGHTS.centreWhileMoving * inPath,
  };
}

const sum = (t: Record<string, number>) => Object.values(t).reduce((a, b) => a + b, 0);

/** Stateful wrapper: adds hysteresis and a minimum dwell time so the panel does not jitter. */
export class LayoutEngine {
  current: Layout | null = null;
  private since = 0;

  update(c: LayoutContext, now = performance.now()): Layout {
    const { lod, why } = chooseLod(c);
    const scored = Object.keys(SLOTS).map((slot) => {
      const rect = rectFor(slot, lod);
      const terms = slotCost(rect, c);
      return { slot, rect, terms, cost: sum(terms) };
    });
    scored.sort((a, b) => a.cost - b.cost);
    let best = scored[0];
    const cur = this.current && scored.find((s) => s.slot === this.current!.slot);
    const lodChanged = !this.current || this.current.lod !== lod;
    if (cur && !lodChanged) {
      const dwell = now - this.since < MIN_DWELL_MS;
      if (dwell || best.cost > cur.cost - WEIGHTS.switchPenalty) best = cur;
    }
    if (!this.current || best.slot !== this.current.slot || lodChanged) this.since = now;
    const reasons = [why, explain(best.slot, best.terms, c)];
    this.current = { lod, slot: best.slot, rect: best.rect, cost: best.cost, terms: best.terms, reasons };
    return this.current;
  }
}

function explain(slot: string, t: Record<string, number>, c: LayoutContext): string {
  const bits: string[] = [];
  if (c.faces.length) bits.push(t.coverFace < 0.05 ? "clear of faces" : "overlaps a face (no free slot)");
  if (c.motion >= WALKING) bits.push(t.centreWhileMoving < 0.05 ? "out of the walking path" : "partly in the walking path");
  if (t.coverGaze > 0.05) bits.push("over the gaze point");
  else bits.push("near the gaze point");
  return `${slot}: ${bits.join(", ")}`;
}

/** Shorten an answer to the chosen level of detail. */
export function shorten(text: string, lod: Lod): string {
  if (lod === "full") return text;
  const first = text.match(/^.*?[.!?](\s|$)/)?.[0]?.trim() ?? text;
  if (lod === "brief") return first;
  const words = first.replace(/[.!?]$/, "").split(/\s+/);
  return words.length <= 8 ? words.join(" ") : words.slice(0, 8).join(" ").replace(/[,;:]$/, "") + "…";
}

/** Motion from consecutive frames: mean absolute grey-level change on a tiny thumbnail (0..1, smoothed). */
export class MotionMeter {
  private prev: Float32Array | null = null;
  private c = document.createElement("canvas");
  value = 0;
  constructor(private gain = 12) {
    this.c.width = 32;
    this.c.height = 24;
  }
  update(frame: HTMLCanvasElement): number {
    const ctx = this.c.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(frame, 0, 0, 32, 24);
    const d = ctx.getImageData(0, 0, 32, 24).data;
    const g = new Float32Array(32 * 24);
    for (let i = 0; i < g.length; i++) g[i] = (d[i * 4] + d[i * 4 + 1] + d[i * 4 + 2]) / 765;
    let diff = 0;
    if (this.prev) for (let i = 0; i < g.length; i++) diff += Math.abs(g[i] - this.prev[i]);
    this.prev = g;
    const raw = Math.min(1, (diff / g.length) * this.gain);
    this.value = 0.85 * this.value + 0.15 * raw;
    return this.value;
  }
}
