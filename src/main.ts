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
import { SYSTEM } from "./prompt.ts";
import { arSupported, startAR, type ArSession } from "./xr.ts";
import { LayoutEngine, MotionMeter, WALKING, normalise, shorten, type Layout } from "./layout.ts";

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const params = new URLSearchParams(location.search);
const MAX_SIDE = Number(params.get("res") ?? 640); // processing resolution (longest side)
const DETECT_EVERY = Math.max(1, Number(params.get("every") ?? 1)); // run detection every N frames
const COLORS: Record<Category, string> = { self_face: "#3fb68b", bystander_face: "#f0a030", screen: "#d0454c" };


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
let source: HTMLVideoElement | HTMLImageElement | "synthetic" | "xr" | null = null;
let xr: ArSession | null = null;
let xrHasFrame = false;
let stream: MediaStream | null = null;
const adapter = new BystanderAdapter();

// ---------- sample scenes (the online version replays recorded answers for these) ----------
interface Sample {
  id: string; title: string; file: string; questions: string[];
  answers: Record<string, string>; // "<hidden categories, sorted, comma-joined>|<question>" -> recorded model answer
  model: string; licence: string; licenceUrl: string; source: string;
}
let samples: Sample[] = [];
let sample: Sample | null = null;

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
function useSample(i: number) {
  stopCamera();
  sample = samples[i] ?? null;
  if (!sample) return;
  facing = "environment"; // a third-person scene: everyone in it is a bystander
  markedMe = null;
  const img = new Image();
  img.onload = () => {
    source = img;
    status("");
  };
  img.src = sample.file;
  $<HTMLSelectElement>("source").value = `sample:${i}`;
  const cr = $("credit");
  cr.hidden = false;
  cr.innerHTML = "";
  const a = (href: string, text: string) => Object.assign(document.createElement("a"), { href, textContent: text, target: "_blank", rel: "noopener" });
  cr.append("Photo: COCO val2017 / ", a(sample.source, "Flickr"), ", ", a(sample.licenceUrl, sample.licence), ". Shown resized; the right pane is what would be sent.");
  renderChips();
  updateFacingNote();
}
function renderChips() {
  const box = $("chips");
  box.innerHTML = "";
  box.hidden = !sample;
  if (!sample) return;
  for (const q of sample.questions) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = q;
    b.onclick = () => {
      $<HTMLInputElement>("q").value = q;
      ask(q);
    };
    box.append(b);
  }
  if (mode === "replay") {
    const h = document.createElement("span");
    h.className = "hint";
    h.textContent = "Recorded answers · switch the policy and ask again";
    box.append(h);
  }
}
function leaveSample() {
  sample = null;
  $("credit").hidden = true;
  renderChips();
}

function useImage(file: File) {
  stopCamera();
  leaveSample();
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
  if (v.startsWith("sample:")) return useSample(Number(v.slice(7)));
  if (v === "image") $<HTMLInputElement>("file").click();
  else if (v === "synthetic") {
    stopCamera();
    leaveSample();
    source = "synthetic";
    status("");
  } else {
    leaveSample();
    useCamera(v as Facing);
  }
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
  if (source === "xr") return xrHasFrame; // xr.ts already wrote the camera frame into `work`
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
  if (adaptiveOn()) {
    // gaze marker
    const g = gazePoint();
    const gx = g.x * work.width, gy = g.y * work.height, r = Math.max(8, work.width / 60);
    ctx.strokeStyle = "rgb(255 255 255 / 0.9)";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(gx, gy, r, 0, Math.PI * 2);
    ctx.moveTo(gx - r * 1.6, gy);
    ctx.lineTo(gx - r * 0.6, gy);
    ctx.moveTo(gx + r * 0.6, gy);
    ctx.lineTo(gx + r * 1.6, gy);
    ctx.stroke();
  }
}

// ---------- adaptive layout ----------
const engine = new LayoutEngine();
const meter = new MotionMeter();
let accelMotion = 0;
let pointerGaze = { x: 0.5, y: 0.5 };
let layout: Layout | null = null;
let lastAnswer: { q: string; text: string } | null = null;
let expanded = false;
const adaptiveOn = () => $<HTMLInputElement>("adaptive").checked;
const gazePoint = () => ($<HTMLSelectElement>("gaze").value === "pointer" && !xr ? pointerGaze : { x: 0.5, y: 0.5 });

// Phone / headset: device acceleration as a walking signal (deviation of |a| from gravity, smoothed).
addEventListener("devicemotion", (e) => {
  const a = e.accelerationIncludingGravity;
  if (!a || a.x == null || a.y == null || a.z == null) return;
  const dev = Math.abs(Math.hypot(a.x, a.y, a.z) - 9.81);
  accelMotion = 0.9 * accelMotion + 0.1 * Math.min(1, dev / 2.5);
});

/** The canvas is letterboxed (object-fit: contain): where the frame actually is inside its box. */
function contentRect(container: DOMRect) {
  const a = work.width / Math.max(1, work.height), A = container.width / Math.max(1, container.height);
  const w = A > a ? container.height * a : container.width, h = A > a ? container.height : container.width / a;
  return { x: (container.width - w) / 2, y: (container.height - h) / 2, w, h };
}
view.addEventListener("mousemove", (e) => {
  const r = view.getBoundingClientRect(), c = contentRect(r);
  pointerGaze = {
    x: Math.min(1, Math.max(0, (e.clientX - r.left - c.x) / c.w)),
    y: Math.min(1, Math.max(0, (e.clientY - r.top - c.y) / c.h)),
  };
});

function updateLayout() {
  const ans = $("answer");
  const why = $("layoutWhy");
  if (!adaptiveOn() || !lastDet || !work.width) {
    if (layout || ans.classList.contains("adaptive")) {
      ans.classList.remove("adaptive", "glance");
      ans.style.cssText = "";
      why.textContent = "";
      layout = null;
      renderAnswerText();
    }
    return;
  }
  // Frame motion means wearer motion only for an outward camera (phone back / headset); a desk
  // webcam sees other people moving instead. Device acceleration counts wherever it exists.
  const egoCamera = !!xr || (facing === "environment" && source instanceof HTMLVideoElement);
  const frameMotion = egoCamera ? meter.update(work) : 0;
  const motion = $<HTMLInputElement>("walk").checked ? 1 : Math.max(frameMotion, accelMotion);
  const W = work.width, H = work.height;
  const people = lastDet.objects.filter((o) => o.label === "person");
  layout = engine.update({
    faces: lastDet.faces.map((f) => normalise(f.box, W, H)),
    people: people.map((o) => normalise(o.box, W, H)),
    motion,
    gaze: gazePoint(),
  });
  const box = xr ? new DOMRect(0, 0, innerWidth, innerHeight) : ans.parentElement!.getBoundingClientRect();
  const c = contentRect(box);
  const r = layout.rect;
  const nPeople = Math.max(lastDet.faces.length, people.length);
  ans.classList.add("adaptive");
  ans.classList.toggle("glance", layout.lod === "glance" && !expanded);
  Object.assign(ans.style, {
    position: xr ? "fixed" : "absolute",
    left: `${c.x + r.x * c.w}px`,
    top: `${c.y + r.y * c.h}px`,
    width: `${r.w * c.w}px`,
    maxHeight: expanded ? "60%" : "45%",
  });
  // the slot size is an estimate: keep the real panel (height follows its text) inside the frame
  const bottom = c.y + c.h - 6;
  const top = c.y + r.y * c.h;
  if (top + ans.offsetHeight > bottom) ans.style.top = `${Math.max(c.y + 6, bottom - ans.offsetHeight)}px`;
  why.innerHTML =
    `Context: <b>${nPeople}</b> ${nPeople === 1 ? "person" : "people"} · motion <b>${motion.toFixed(2)}</b>` +
    `${motion >= WALKING ? " (walking)" : ""} → <b>${layout.lod}</b> · ${layout.reasons.join("; ")}`;
  renderAnswerText();
}

function renderAnswerText() {
  const a = document.querySelector<HTMLElement>("#answer .a");
  if (!a || !lastAnswer) return;
  const lod = layout && !expanded ? layout.lod : "full";
  const short = shorten(lastAnswer.text, lod);
  if (a.textContent !== short) a.textContent = short;
  let more = document.querySelector<HTMLElement>("#answer .more");
  const cut = short !== lastAnswer.text;
  if (cut && !more) {
    more = document.createElement("div");
    more.className = "more";
    more.textContent = "tap for the full answer";
    $("answer").append(more);
  } else if (!cut && more) more.remove();
}
$("answer").addEventListener("click", () => {
  if (!lastAnswer) return;
  expanded = !expanded;
  updateLayout();
});

// stats
let frames = 0, detections = 0, detMsSum = 0, lastStat = performance.now(), fps = 0, detFps = 0, detMs = 0;
let frameNo = 0;

function tick() {
  requestAnimationFrame(tick);
  if (!xr) step();
}

function step() {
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
  updateLayout();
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

let busy = false;
async function ask(question: string) {
  if (!source || busy) return;
  busy = true;
  document.querySelectorAll<HTMLButtonElement>("#chips button").forEach((b) => (b.disabled = true));
  const image = toJpeg(out);
  const sentCounts = countByCategory(redactions);
  const ans = $("answer");
  ans.className = "answer";
  ans.hidden = false;
  ans.innerHTML = `<div class="q"></div><div class="a">Thinking…</div>`;
  lastAnswer = null;
  ans.querySelector(".q")!.textContent = question;
  $<HTMLButtonElement>("send").disabled = true;

  const r = mode === "replay" ? await replayAnswer(question) : await chat(transport, { system: SYSTEM, messages: [{ role: "user", content: question }], images: [image] });

  ans.classList.toggle("error", !!r.error);
  ans.querySelector(".a")!.textContent = r.error ? `⚠ ${r.error.message}` : r.text;
  lastAnswer = r.error ? null : { q: question, text: r.text };
  expanded = false;
  if (!r.error) renderAnswerText();
  $<HTMLButtonElement>("send").disabled = false;
  document.querySelectorAll<HTMLButtonElement>("#chips button").forEach((b) => (b.disabled = false));
  busy = false;

  const li = document.createElement("li");
  const hidden = CATEGORIES.filter((k) => sentCounts[k]).map((k) => `${sentCounts[k]} ${CATEGORY_LABEL[k].toLowerCase()}`);
  li.textContent =
    `${new Date().toLocaleTimeString()} · ${POLICY_LABEL[policy]} · hidden: ${hidden.join(", ") || "nothing"} ` +
    `(${(coverage * 100).toFixed(1)}% of frame) · ${r.error ? r.error.code : `${r.model}, ${r.latencyMs} ms`}`;
  logEl.prepend(li);
  $("logCount").textContent = String(++logN);
}

/**
 * Replay (GitHub Pages): no model is called. A camera frame never repeats byte for byte, so answers
 * are looked up by sample scene + which categories are hidden in this frame + question. They are the
 * model's real replies to the same filtered images, recorded during the eval (tools/build-samples.py).
 */
async function replayAnswer(question: string): Promise<{ text: string; error?: { code: string; message: string }; model: string; latencyMs: number }> {
  const miss = (message: string) => ({ text: "", error: { code: "replay_miss", message }, model: "replay", latencyMs: 0 });
  if (!sample) return miss("This online copy has no live model. Pick a sample scene, or run it locally to use the camera (see README).");
  const hidden = CATEGORIES.filter((k) => redactions.some((r) => r.category === k)).sort().join(",");
  const text = sample.answers[`${hidden}|${question}`];
  if (text === undefined) {
    return miss(
      sample.questions.includes(question)
        ? "No recording for this combination of hidden regions. Use one of the three policy presets."
        : "This online copy only has recorded answers for the suggested questions. Run it locally to ask anything.",
    );
  }
  await new Promise((ok) => setTimeout(ok, 600));
  return { text, model: `${sample.model} (recorded)`, latencyMs: 0 };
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

// ---------- WebXR (phone / headset) ----------
const moved: { el: HTMLElement; parent: Node; next: Node | null }[] = [];
function moveInto(el: HTMLElement, slot: HTMLElement) {
  moved.push({ el, parent: el.parentNode!, next: el.nextSibling });
  slot.append(el);
}
function xrNote(text: string) {
  const n = $("xrNote");
  n.textContent = text;
  n.hidden = !text;
}
async function enterAR() {
  stopCamera();
  leaveSample();
  facing = "environment"; // the wearer is behind the camera: every face is a bystander
  markedMe = null;
  updateFacingNote();
  const overlay = $("xrOverlay");
  overlay.hidden = false;
  moveInto(seg, $("xrPolicySlot"));
  moveInto($("banner"), $("xrAnswerSlot"));
  moveInto($("answer"), $("xrAnswerSlot"));
  moveInto(document.querySelector<HTMLElement>(".dock")!, $("xrDockSlot"));
  const xrOut = $<HTMLCanvasElement>("xrOut");
  try {
    xr = await startAR({
      overlay,
      work,
      maxSide: MAX_SIDE,
      readEvery: 3,
      onFrame(fresh) {
        if (fresh) xrHasFrame = true;
        if (xr?.path === "none" && source === "xr") tryMediaInAR();
        step();
        if (xrOut.width !== out.width || xrOut.height !== out.height) (xrOut.width = out.width), (xrOut.height = out.height);
        if (out.width) xrOut.getContext("2d")!.drawImage(out, 0, 0);
      },
      onEnd: exitARCleanup,
    });
  } catch (e) {
    exitARCleanup();
    status(`Could not start AR: ${(e as Error).message}`);
    return;
  }
  source = "xr";
  xrHasFrame = false;
  xrNote(xr.path === "raw" ? "" : "Looking for camera access…");
  if (xr.path === "none") tryMediaInAR();
}
let triedMedia = false;
async function tryMediaInAR() {
  if (triedMedia) return;
  triedMedia = true;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment", width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
    const v = document.createElement("video");
    v.muted = true;
    v.playsInline = true;
    v.srcObject = stream;
    await v.play();
    source = v;
    xr?.setPath("media");
    xrNote("");
  } catch {
    xrNote("This browser does not give camera pixels to web pages in AR, so nothing can be filtered or sent. Exit AR to use the camera view.");
  }
}
function exitARCleanup() {
  xr = null;
  triedMedia = false;
  stopCamera();
  for (const m of moved.reverse()) m.parent.insertBefore(m.el, m.next);
  moved.length = 0;
  $("xrOverlay").hidden = true;
  xrNote("");
  if (source === "xr" || source instanceof HTMLVideoElement) {
    source = null;
    $<HTMLSelectElement>("source").value = "environment";
    useCamera("environment");
  }
}
$("enterAR").onclick = () => void enterAR();
$("xrExit").onclick = () => void xr?.end();
arSupported().then((ok) => ($("enterAR").hidden = !ok));

// ---------- start ----------
(async () => {
  try {
    detectors = await Detectors.create(status, undefined, params.get("face") === "short" ? "short" : "full");
  } catch (e) {
    status(`Could not load on-device models: ${(e as Error).message}`);
    return;
  }
  try {
    samples = await fetch("samples/samples.json").then((r) => r.json());
  } catch {
    samples = [];
  }
  const group = $("samplesGroup");
  samples.forEach((sm, i) => group.append(new Option(sm.title, `sample:${i}`)));

  const s = params.get("source");
  if (s?.startsWith("sample") || (mode === "replay" && s !== "synthetic" && s !== "camera" && samples.length)) {
    useSample(Number(s?.split(":")[1] ?? 0) || 0);
  } else if (s === "synthetic") {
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
