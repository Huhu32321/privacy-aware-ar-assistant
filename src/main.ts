import "../core/ui-kit/theme.css";
import "./app.css";
import { chat } from "../core/llm/chat.ts";
import { getMode, transportFor } from "../core/replay/mode.ts";
import { mountModeBar } from "../core/ui-kit/components.ts";
import { initDemoMode } from "../core/record/demo-mode.ts";
import { Detectors, type DetectResult } from "./detect.ts";
import {
  BystanderAdapter, CATEGORIES, CATEGORY_LABEL, POLICY_LABEL, PRESETS, classify, countByCategory, selectRedactions,
  type Category, type Facing, type PolicyName, type Region,
} from "./policy.ts";
import { renderRedacted, toJpeg } from "./redact.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const MAX_SIDE = Number(params.get("res") ?? 640); // processing resolution (longest side)
const DETECT_EVERY = Math.max(1, Number(params.get("every") ?? 1)); // run detection every N frames
const COLORS: Record<Category, string> = { self_face: "#3fb68b", bystander_face: "#f0a030", screen: "#d0454c" };

const SYSTEM =
  "You are the assistant in an always-on AR headset. You see one camera frame and a question. " +
  "Some regions of the frame may have been blurred or covered on-device for privacy. Answer in at most two short sentences.";

const mode = getMode();
const transport = transportFor(mode);
const demo = initDemoMode();
mountModeBar(mode);

// ---------- state ----------
let policy: PolicyName = "off";
let enabled: Record<Category, boolean> = { ...PRESETS.off };
let facing: Facing = "user";
let markedMe: { x: number; y: number } | null = null;
let regions: Region[] = [];
let redactions: Region[] = [];
let lastDet: DetectResult | null = null;
let coverage = 0;
let detectors: Detectors | null = null;
let source: HTMLVideoElement | HTMLImageElement | "synthetic" | null = null;
let stream: MediaStream | null = null;
const adapter = new BystanderAdapter();

const work = document.createElement("canvas"); // clean frame at processing resolution
const view = $<HTMLCanvasElement>("view");
const out = $<HTMLCanvasElement>("out");

// ---------- policy UI ----------
const seg = $("policy");
for (const p of Object.keys(POLICY_LABEL) as PolicyName[]) {
  const b = document.createElement("button");
  b.type = "button";
  b.role = "radio";
  b.dataset.policy = p;
  b.textContent = POLICY_LABEL[p];
  b.onclick = () => setPolicy(p);
  seg.append(b);
}
const cats = $("cats");
const catBoxes = {} as Record<Category, HTMLInputElement>;
for (const c of CATEGORIES) {
  const l = document.createElement("label");
  const i = document.createElement("input");
  i.type = "checkbox";
  i.onchange = () => {
    enabled[c] = i.checked;
    policy = (Object.keys(PRESETS) as PolicyName[]).find((p) => CATEGORIES.every((k) => PRESETS[p][k] === enabled[k])) ?? policy;
    syncPolicyUI();
  };
  catBoxes[c] = i;
  const sw = document.createElement("span");
  sw.className = "swatch";
  sw.style.background = COLORS[c];
  l.append(i, sw, ` Hide ${CATEGORY_LABEL[c].toLowerCase()}`);
  cats.append(l);
}

function setPolicy(p: PolicyName) {
  policy = p;
  enabled = { ...PRESETS[p] };
  syncPolicyUI();
}
function syncPolicyUI() {
  const custom = !CATEGORIES.every((k) => PRESETS[policy][k] === enabled[k]);
  seg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-checked", String(!custom && b.dataset.policy === policy)));
  for (const c of CATEGORIES) catBoxes[c].checked = enabled[c];
}
setPolicy("off");

let bannerTimer: ReturnType<typeof setTimeout> | undefined;
function showBanner(text: string) {
  const b = $("banner");
  b.textContent = text;
  b.hidden = false;
  clearTimeout(bannerTimer);
  bannerTimer = setTimeout(() => (b.hidden = true), 3500);
}

// ---------- sources ----------
const status = (s: string) => ($("status").textContent = s);

async function useCamera(f: Facing) {
  stopCamera();
  facing = f;
  markedMe = null;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: f, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
  } catch (e) {
    status(`Camera unavailable (${(e as Error).name}). Pick "Image file…" instead.`);
    source = null;
    return;
  }
  const v = document.createElement("video");
  v.muted = true;
  v.playsInline = true;
  v.srcObject = stream;
  await v.play();
  source = v;
  status("");
}
function stopCamera() {
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
}
function useImage(file: File) {
  stopCamera();
  facing = "environment"; // a photo of a scene: everyone in it is a bystander
  markedMe = null;
  const img = new Image();
  img.onload = () => {
    source = img;
    status("");
  };
  img.src = URL.createObjectURL(file);
}

$<HTMLSelectElement>("source").onchange = (e) => {
  const v = (e.target as HTMLSelectElement).value;
  if (v === "image") $<HTMLInputElement>("file").click();
  else if (v === "synthetic") {
    stopCamera();
    source = "synthetic";
    status("");
  } else useCamera(v as Facing);
  updateFacingNote();
};
$<HTMLInputElement>("file").onchange = (e) => {
  const f = (e.target as HTMLInputElement).files?.[0];
  if (f) useImage(f);
  updateFacingNote();
};
function updateFacingNote() {
  $("facingNote").textContent =
    facing === "user" ? "· front camera: largest face = you (click a face to mark it)" : "· every face is treated as a bystander";
  $("clearMe").hidden = facing !== "user";
}
$("clearMe").onclick = () => (markedMe = null);

view.addEventListener("click", (e) => {
  if (facing !== "user" || !lastDet) return;
  const r = view.getBoundingClientRect();
  const sx = view.width / r.width, sy = view.height / r.height;
  const x = (e.clientX - r.left) * sx, y = (e.clientY - r.top) * sy;
  const hit = lastDet.faces.find((f) => x >= f.box.x && x <= f.box.x + f.box.w && y >= f.box.y && y <= f.box.y + f.box.h);
  if (hit) markedMe = { x: hit.box.x + hit.box.w / 2, y: hit.box.y + hit.box.h / 2 };
});

// ---------- frame loop ----------
function drawSource(): boolean {
  let w: number, h: number;
  if (source === "synthetic") (w = 1280), (h = 720);
  else if (source instanceof HTMLVideoElement) {
    if (source.readyState < 2) return false;
    (w = source.videoWidth), (h = source.videoHeight);
  } else if (source instanceof HTMLImageElement) (w = source.naturalWidth), (h = source.naturalHeight);
  else return false;
  const s = Math.min(1, MAX_SIDE / Math.max(w, h));
  const W = Math.round(w * s), H = Math.round(h * s);
  if (work.width !== W || work.height !== H) (work.width = W), (work.height = H);
  const ctx = work.getContext("2d", { willReadFrequently: false })!;
  if (source === "synthetic") {
    const t = performance.now() / 1000;
    ctx.fillStyle = "#cfd6de";
    ctx.fillRect(0, 0, W, H);
    for (let i = 0; i < 6; i++) {
      ctx.fillStyle = `hsl(${i * 60} 60% 50%)`;
      ctx.fillRect(((Math.sin(t + i) + 1) / 2) * (W - 80), (i / 6) * H, 80, 60);
    }
  } else ctx.drawImage(source, 0, 0, W, H);
  return true;
}

function drawView() {
  view.width = work.width;
  view.height = work.height;
  const ctx = view.getContext("2d")!;
  ctx.drawImage(work, 0, 0);
  ctx.lineWidth = Math.max(2, work.width / 320);
  ctx.font = `${Math.max(11, work.width / 55)}px system-ui, sans-serif`;
  for (const r of regions) {
    const on = enabled[r.category];
    ctx.strokeStyle = COLORS[r.category];
    ctx.setLineDash(on ? [] : [6, 5]);
    ctx.strokeRect(r.box.x, r.box.y, r.box.w, r.box.h);
    const label = `${r.category === "self_face" ? "you" : r.category === "bystander_face" ? "bystander" : "screen"}${on ? " · hidden" : ""}`;
    ctx.fillStyle = COLORS[r.category];
    ctx.fillRect(r.box.x, r.box.y - 18, ctx.measureText(label).width + 10, 18);
    ctx.fillStyle = "#fff";
    ctx.fillText(label, r.box.x + 5, r.box.y - 5);
  }
  ctx.setLineDash([]);
}

// stats
let frames = 0, detections = 0, detMsSum = 0, lastStat = performance.now(), fps = 0, detFps = 0, detMs = 0;
let frameNo = 0;

function tick() {
  requestAnimationFrame(tick);
  if (!detectors || !drawSource()) return;
  frameNo++;
  if (frameNo % DETECT_EVERY === 0) {
    lastDet = detectors.detect(work);
    detections++;
    detMsSum += lastDet.ms;
    regions = classify(lastDet, facing, markedMe);
    const me = regions.find((r) => r.category === "self_face");
    if (me && markedMe) markedMe = { x: me.box.x + me.box.w / 2, y: me.box.y + me.box.h / 2 };
    if ($<HTMLInputElement>("adapt").checked && adapter.update(regions, policy)) {
      setPolicy("bystanders");
      showBanner("Bystander detected — switching to protected mode");
      demo.caption("Bystander detected → bystander faces are now hidden before anything is sent", 3500);
    }
  }
  redactions = selectRedactions(regions, enabled);
  drawView();
  coverage = renderRedacted(work, out, redactions);
  frames++;

  const now = performance.now();
  if (now - lastStat > 1000) {
    const dt = (now - lastStat) / 1000;
    fps = frames / dt;
    detFps = detections / dt;
    detMs = detections ? detMsSum / detections : 0;
    frames = detections = detMsSum = 0;
    lastStat = now;
    const c = countByCategory(regions);
    $("counts").innerHTML =
      `<span>Hidden now: <b>${redactions.length}</b> region(s)</span>` +
      CATEGORIES.map((k) => `<span style="color:${COLORS[k]}">${CATEGORY_LABEL[k]}: <b>${c[k]}</b> seen</span>`).join("") +
      `<span>Area hidden: <b>${(coverage * 100).toFixed(1)}%</b></span>`;
    $("stats").textContent =
      `render ${fps.toFixed(1)} fps · detection ${detFps.toFixed(1)} /s · ${detMs.toFixed(1)} ms per frame (face+object) · ` +
      `${detectors.delegate} · ${work.width}×${work.height} · every ${DETECT_EVERY} frame(s)`;
    if (params.has("bench")) console.log(`[bench] fps=${fps.toFixed(1)} det=${detFps.toFixed(1)}/s detMs=${detMs.toFixed(1)} delegate=${detectors.delegate} res=${work.width}x${work.height}`);
  }
}

// ---------- asking ----------
const logEl = $("log");
let logN = 0;

async function ask(question: string) {
  if (!source) return;
  const image = toJpeg(out);
  const sentCounts = countByCategory(redactions);
  const ans = $("answer");
  ans.className = "answer";
  ans.hidden = false;
  ans.innerHTML = `<div class="q"></div><div class="a">Thinking…</div>`;
  ans.querySelector(".q")!.textContent = question;
  $<HTMLButtonElement>("send").disabled = true;

  const r = await chat(transport, { system: SYSTEM, messages: [{ role: "user", content: question }], images: [image] });

  ans.classList.toggle("error", !!r.error);
  ans.querySelector(".a")!.textContent = r.error ? `⚠ ${r.error.message}` : r.text;
  $<HTMLButtonElement>("send").disabled = false;

  const li = document.createElement("li");
  const hidden = CATEGORIES.filter((k) => sentCounts[k]).map((k) => `${sentCounts[k]} ${CATEGORY_LABEL[k].toLowerCase()}`);
  li.textContent =
    `${new Date().toLocaleTimeString()} · ${POLICY_LABEL[policy]} · hidden: ${hidden.join(", ") || "nothing"} ` +
    `(${(coverage * 100).toFixed(1)}% of frame) · ${r.error ? r.error.code : `${r.model}, ${r.latencyMs} ms`}`;
  logEl.prepend(li);
  $("logCount").textContent = String(++logN);
}

$<HTMLFormElement>("ask").onsubmit = (e) => {
  e.preventDefault();
  const q = $<HTMLInputElement>("q").value.trim();
  if (q) ask(q);
};

// Voice input (Chrome / Edge). The audio goes to the browser's speech service, not to the LLM.
const SR = (window as any).SpeechRecognition ?? (window as any).webkitSpeechRecognition;
if (SR) {
  const mic = $<HTMLButtonElement>("mic");
  mic.hidden = false;
  mic.onclick = () => {
    const rec = new SR();
    rec.lang = "en-US";
    rec.interimResults = false;
    rec.onresult = (ev: any) => {
      const text = ev.results[0][0].transcript;
      $<HTMLInputElement>("q").value = text;
      ask(text);
    };
    rec.start();
  };
}

// ---------- start ----------
(async () => {
  try {
    detectors = await Detectors.create(status);
  } catch (e) {
    status(`Could not load on-device models: ${(e as Error).message}`);
    return;
  }
  const s = params.get("source");
  if (s === "synthetic") {
    source = "synthetic";
    $<HTMLSelectElement>("source").value = "synthetic";
    status("");
  } else {
    status("Waiting for camera permission…");
    await useCamera("user");
  }
  updateFacingNote();
  requestAnimationFrame(tick);
})();
