/** Batch version of the app's privacy filter, for the eval (see tools/filter.html). Dev server only. */
import { Detectors, type FaceModel } from "./detect.ts";
import { POLICY_LABEL, PRESETS, classify, countByCategory, selectRedactions, type PolicyName } from "./policy.ts";
import { renderRedacted, toJpeg } from "./redact.ts";

const MAX_SIDE = 640; // same processing resolution as the app default
const params = new URLSearchParams(location.search);
const set = params.get("set") ?? "";
const faceModel = (params.get("face") ?? "full") as FaceModel;
const q = (o: Record<string, string>) => new URLSearchParams({ set, ...o }).toString();
const log = document.getElementById("log")!;
const grid = document.getElementById("grid")!;
const say = (s: string) => (log.textContent += `\n${s}`);

async function loadImage(name: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = `/__eval/raw?${q({ name })}`;
  await img.decode();
  return img;
}

(async () => {
  const names: string[] = await (await fetch(`/__eval/list?${q({})}`)).json();
  if (!names.length) {
    log.textContent = `No images in eval/${set ? set + "/" : ""}images-raw.`;
    return;
  }
  const det = await Detectors.create((s) => (log.textContent = s), new URL("/wasm", location.origin).href, faceModel);
  log.textContent = `${names.length} image(s), detector on ${det.delegate}, face model ${det.faceModel}`;

  const manifest: Record<string, unknown> = {};
  const work = document.createElement("canvas");
  const out = document.createElement("canvas");

  for (const name of names) {
    const img = await loadImage(name);
    const s = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    work.width = Math.round(img.naturalWidth * s);
    work.height = Math.round(img.naturalHeight * s);
    work.getContext("2d")!.drawImage(img, 0, 0, work.width, work.height);

    const regions = classify(det.detect(work), "environment", null);
    const entry: Record<string, unknown> = { size: [work.width, work.height], faceModel, detected: countByCategory(regions) };
    for (const policy of Object.keys(PRESETS) as PolicyName[]) {
      const red = selectRedactions(regions, PRESETS[policy]);
      const coverage = renderRedacted(work, out, red);
      const jpeg = toJpeg(out);
      const r = await fetch(`/__eval/save?${q({ policy, name })}`, { method: "POST", body: jpeg });
      if (!r.ok) throw new Error(`save failed: ${await r.text()}`);
      entry[policy] = { hidden: countByCategory(red), coverage: Number(coverage.toFixed(4)) };
      if (policy !== "off") {
        const fig = document.createElement("figure");
        const im = new Image();
        im.src = jpeg;
        fig.append(im, `${name} · ${POLICY_LABEL[policy]} · ${red.length} hidden · ${(coverage * 100).toFixed(1)}%`);
        grid.append(fig);
      }
    }
    manifest[name.replace(/\.(jpe?g|png|webp)$/i, ".jpg")] = entry;
    say(`${name}: ${JSON.stringify(entry.detected)}`);
  }
  await fetch(`/__eval/manifest?${q({})}`, { method: "POST", body: JSON.stringify(manifest) });
  say(`Done. Wrote eval/${set ? set + "/" : ""}images/{off,bystanders,strict}/ and manifest.json`);
  (window as any).__filterDone = true;
})().catch((e) => say(`ERROR: ${e instanceof Error ? e.message : String(e)}`));
