/**
 * Privacy policy: which detected regions get redacted before a frame may leave the device.
 * Pure functions (no DOM), so the eval can reuse exactly the same rules.
 */
import { SCREEN_LABELS, type Box, type DetectResult } from "./detect.ts";

export type Category = "self_face" | "bystander_face" | "screen";
export const CATEGORIES: Category[] = ["self_face", "bystander_face", "screen"];
export const CATEGORY_LABEL: Record<Category, string> = {
  self_face: "My face",
  bystander_face: "Bystander faces",
  screen: "Screens (TV / laptop / phone)",
};

export type PolicyName = "off" | "bystanders" | "strict";
export const POLICY_LABEL: Record<PolicyName, string> = { off: "Off", bystanders: "Protect bystanders", strict: "Strict" };
export const PRESETS: Record<PolicyName, Record<Category, boolean>> = {
  off: { self_face: false, bystander_face: false, screen: false },
  bystanders: { self_face: false, bystander_face: true, screen: false },
  strict: { self_face: true, bystander_face: true, screen: true },
};

/**
 * Camera facing decides who "me" is:
 *  - environment (phone back camera / headset): the wearer is not in view, so every face is a bystander.
 *  - user (laptop front camera): the face the user marked, else the largest face, is "me"; the rest are bystanders.
 * No face recognition: "me" is tracked only by position from frame to frame.
 */
export type Facing = "user" | "environment";

export interface Region {
  category: Category;
  box: Box;
  score: number;
}

const area = (b: Box) => b.w * b.h;
const center = (b: Box) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

export function classify(det: DetectResult, facing: Facing, markedMe: { x: number; y: number } | null): Region[] {
  const regions: Region[] = [];
  let meIdx = -1;
  if (facing === "user" && det.faces.length) {
    if (markedMe) {
      let best = Infinity;
      det.faces.forEach((f, i) => {
        const c = center(f.box);
        const d = Math.hypot(c.x - markedMe.x, c.y - markedMe.y);
        if (d < best && d < Math.max(f.box.w, f.box.h) * 1.5) {
          best = d;
          meIdx = i;
        }
      });
    } else {
      meIdx = det.faces.reduce((bi, f, i, a) => (area(f.box) > area(a[bi].box) ? i : bi), 0);
    }
  }
  det.faces.forEach((f, i) => regions.push({ category: i === meIdx ? "self_face" : "bystander_face", box: f.box, score: f.score }));
  for (const o of det.objects) if (SCREEN_LABELS.has(o.label)) regions.push({ category: "screen", box: o.box, score: o.score });
  return regions;
}

export function selectRedactions(regions: Region[], enabled: Record<Category, boolean>): Region[] {
  return regions.filter((r) => enabled[r.category]);
}

export function countByCategory(regions: Region[]): Record<Category, number> {
  const c = { self_face: 0, bystander_face: 0, screen: 0 };
  for (const r of regions) c[r.category]++;
  return c;
}

/** Context-adaptive escalation: Off -> Protect bystanders once a bystander is seen in most recent frames. */
export class BystanderAdapter {
  private history: boolean[] = [];
  constructor(
    private window = 10,
    private needed = 5,
  ) {}
  /** Returns true when the policy should escalate now. */
  update(regions: Region[], current: PolicyName): boolean {
    this.history.push(regions.some((r) => r.category === "bystander_face"));
    if (this.history.length > this.window) this.history.shift();
    const seen = this.history.filter(Boolean).length;
    if (current === "off" && seen >= this.needed) {
      this.history = [];
      return true;
    }
    return false;
  }
}
