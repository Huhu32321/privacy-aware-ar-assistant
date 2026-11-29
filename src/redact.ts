/** Draws the frame that is allowed to leave the device: faces blurred, screens covered. */
import type { Box } from "./detect.ts";
import type { Category, Region } from "./policy.ts";

// BlazeFace boxes run roughly eyebrows-to-mouth, so faces need a wide margin (chin, forehead, cheeks).
const PAD: Record<Category, number> = { self_face: 0.4, bystander_face: 0.4, screen: 0.04 };

export function padBox(b: Box, pad: number, W: number, H: number): Box {
  const x = Math.max(0, b.x - b.w * pad);
  const y = Math.max(0, b.y - b.h * pad * 1.4); // extra room above for forehead
  const x2 = Math.min(W, b.x + b.w * (1 + pad));
  const y2 = Math.min(H, b.y + b.h * (1 + pad * 1.1)); // and below for the chin
  return { x, y, w: x2 - x, h: y2 - y };
}

/**
 * Faces: heavy blur plus pixelation (blur alone can leave identity cues).
 * Screens: solid fill, since text on a blurred screen can still be partly read.
 */
export function renderRedacted(src: HTMLCanvasElement, out: HTMLCanvasElement, redactions: Region[]): number {
  const W = src.width, H = src.height;
  out.width = W;
  out.height = H;
  const ctx = out.getContext("2d")!;
  ctx.drawImage(src, 0, 0);
  let covered = 0;
  for (const r of redactions) {
    const b = padBox(r.box, PAD[r.category], W, H);
    if (b.w < 2 || b.h < 2) continue;
    covered += b.w * b.h;
    if (r.category === "screen") {
      ctx.fillStyle = "#2b2f36";
      ctx.fillRect(b.x, b.y, b.w, b.h);
      ctx.fillStyle = "#9aa1ab";
      ctx.font = `${Math.max(12, Math.min(b.w, b.h) * 0.12)}px system-ui, sans-serif`;
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText("screen hidden", b.x + b.w / 2, b.y + b.h / 2);
    } else {
      pixelate(ctx, src, b);
    }
  }
  return Math.min(1, covered / (W * H)); // upper bound (overlaps counted twice)
}

const tmp = document.createElement("canvas");
function pixelate(ctx: CanvasRenderingContext2D, src: HTMLCanvasElement, b: Box) {
  const cells = 8; // 8x8 blocks over the whole face: no identifiable detail survives
  tmp.width = cells;
  tmp.height = Math.max(1, Math.round((cells * b.h) / b.w));
  const t = tmp.getContext("2d")!;
  t.imageSmoothingEnabled = true;
  t.drawImage(src, b.x, b.y, b.w, b.h, 0, 0, tmp.width, tmp.height);
  ctx.save();
  ctx.beginPath();
  ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2);
  ctx.clip();
  ctx.imageSmoothingEnabled = false;
  ctx.filter = "blur(6px)";
  ctx.drawImage(tmp, 0, 0, tmp.width, tmp.height, b.x, b.y, b.w, b.h);
  ctx.restore();
}

/** JPEG data URL, longest side capped, for sending to the model. */
export function toJpeg(c: HTMLCanvasElement, maxSide = 768, quality = 0.85): string {
  const s = Math.min(1, maxSide / Math.max(c.width, c.height));
  if (s === 1) return c.toDataURL("image/jpeg", quality);
  const o = document.createElement("canvas");
  o.width = Math.round(c.width * s);
  o.height = Math.round(c.height * s);
  o.getContext("2d")!.drawImage(c, 0, 0, o.width, o.height);
  return o.toDataURL("image/jpeg", quality);
}
