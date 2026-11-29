// Picks candidate eval photos from COCO val2017 (annotations in eval/coco/annotations).
// Criteria: redistributable license, indoor, 1-3 people, at least one face large enough for the
// on-device short-range face model, preferably a screen (tv / laptop / cell phone).
// Usage: node scripts/coco-select.mjs [N=40]  -> eval/coco/candidates.json
import { readFileSync, writeFileSync } from "node:fs";

const N = Number(process.argv[2] ?? 40);
const A = "eval/coco/annotations";
const inst = JSON.parse(readFileSync(`${A}/instances_val2017.json`, "utf8"));
const kp = JSON.parse(readFileSync(`${A}/person_keypoints_val2017.json`, "utf8"));
const caps = JSON.parse(readFileSync(`${A}/captions_val2017.json`, "utf8"));

const OK_LICENSE = new Set([4, 5, 7, 8]); // BY, BY-SA, no known restrictions, US Gov
const licName = Object.fromEntries(inst.licenses.map((l) => [l.id, l]));
const cat = Object.fromEntries(inst.categories.map((c) => [c.id, c.name]));
const SCREENS = new Set(["tv", "laptop", "cell phone"]);
const INDOOR = new Set(["chair", "couch", "bed", "dining table", "toilet", "tv", "laptop", "mouse", "remote", "keyboard", "microwave", "oven", "refrigerator", "sink", "book", "clock", "vase", "potted plant", "cup", "bottle", "wine glass", "bowl"]);

const byImg = new Map();
for (const a of inst.annotations) {
  const e = byImg.get(a.image_id) ?? { labels: [], screens: [] };
  const name = cat[a.category_id];
  e.labels.push(name);
  if (SCREENS.has(name)) e.screens.push({ label: name, area: a.area });
  byImg.set(a.image_id, e);
}

// Face width estimate from keypoints (0 nose, 1/2 eyes, 3/4 ears; v>0 = labelled)
const faces = new Map();
for (const a of kp.annotations) {
  if (a.iscrowd) continue;
  const k = a.keypoints, pt = (i) => (k[i * 3 + 2] > 0 ? [k[i * 3], k[i * 3 + 1]] : null);
  const d = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1]);
  const le = pt(1), re = pt(2), lear = pt(3), rear = pt(4), nose = pt(0);
  let w = 0;
  if (lear && rear) w = d(lear, rear);
  else if (le && re) w = d(le, re) * 2.2;
  else if (nose && (lear || rear)) w = d(nose, lear || rear) * 2;
  const arr = faces.get(a.image_id) ?? [];
  arr.push({ w: Math.round(w), visible: !!(nose && (le || re)) });
  faces.set(a.image_id, arr);
}
const capBy = new Map();
for (const c of caps.annotations) capBy.set(c.image_id, [...(capBy.get(c.image_id) ?? []), c.caption.trim()]);

const out = [];
for (const img of inst.images) {
  if (!OK_LICENSE.has(img.license)) continue;
  const e = byImg.get(img.id);
  if (!e) continue;
  const people = e.labels.filter((l) => l === "person").length;
  if (people < 1 || people > 3) continue;
  const indoor = e.labels.filter((l) => INDOOR.has(l)).length;
  if (indoor < 2) continue;
  const f = (faces.get(img.id) ?? []).filter((x) => x.visible);
  // largest face as a fraction of the image width after scaling to 640 px on the long side
  const scale = 640 / Math.max(img.width, img.height);
  const big = Math.max(0, ...f.map((x) => x.w)) * scale;
  if (big < 28) continue; // too small for the short-range face model
  out.push({
    id: img.id, file: img.file_name, url: img.coco_url, flickr: img.flickr_url, license: licName[img.license].name,
    licenseUrl: licName[img.license].url, w: img.width, h: img.height, people, facePx640: Math.round(big),
    screens: [...new Set(e.screens.map((s) => s.label))], objects: [...new Set(e.labels)].filter((l) => l !== "person"),
    captions: capBy.get(img.id) ?? [],
  });
}
// screens first, then bigger faces
out.sort((a, b) => (b.screens.length > 0) - (a.screens.length > 0) || b.facePx640 - a.facePx640);
writeFileSync("eval/coco/candidates.json", JSON.stringify(out.slice(0, N), null, 2));
console.log(`eligible: ${out.length}, with screens: ${out.filter((o) => o.screens.length).length}; wrote top ${Math.min(N, out.length)}`);
for (const o of out.slice(0, N)) console.log(`${o.id}\t${o.license.slice(0, 22).padEnd(22)}\tppl=${o.people}\tface=${o.facePx640}px\t${o.screens.join("+") || "-"}\t${o.captions[0]}`);
