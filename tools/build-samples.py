"""Build the sample scenes for the online (replay) version from the eval run's recordings.

    python tools/build-samples.py

For each sample scene it copies the 640-px original to public/samples/ and writes
public/samples/samples.json with the vision model's recorded answers, one per
(set of hidden categories, question). The answers are the first recorded reply in
eval/recordings for exactly that filtered image + question + system prompt, so the
page shows real model output, not text written by hand. No API calls.
"""
import base64
import hashlib
import json
import os
import shutil

SCENES = [  # CC BY 2.0 COCO photos only (credit shown on the page)
    {"id": "coco-9483", "title": "Office desk"},
    {"id": "coco-177015", "title": "Laptop and cat"},
    {"id": "coco-345356", "title": "Two people at a table"},
]
# taken from src/prompt.ts so a change there is noticed here
SYSTEM_TS = open("src/prompt.ts", encoding="utf-8").read()

cases = {c["id"]: c for c in map(json.loads, open("eval/cases.jsonl", encoding="utf-8"))}
manifest = json.load(open("eval/images/manifest.json", encoding="utf-8"))
licences = {}
for line in open("eval/IMAGES.md", encoding="utf-8"):
    cells = [c.strip() for c in line.strip().strip("|").split("|")]
    if len(cells) == 4 and cells[0].endswith(".jpg"):
        text, url = cells[2].split("](")
        licences[cells[0]] = {"licence": text.lstrip("[").replace("Attribution License", "CC BY 2.0"),
                              "licenceUrl": url.rstrip(")"), "source": cells[3]}

recs = []
for name in sorted(os.listdir("eval/recordings")):
    if name.endswith(".jsonl"):
        recs += [json.loads(l) for l in open(os.path.join("eval/recordings", name), encoding="utf-8") if l.strip()]


def image_hashes(path):
    raw = open(path, "rb").read()
    url = "data:image/jpeg;base64," + base64.b64encode(raw).decode()
    return {hashlib.sha256(raw).hexdigest(), hashlib.sha256(url.encode()).hexdigest()}


def answer_for(path, question):
    hs = image_hashes(path)
    hits = [r for r in recs
            if r["request"].get("provider") == "qwen"
            and r["request"]["messages"][-1]["content"] == question
            and r["request"]["images"] and r["request"]["images"][0]["sha256"] in hs
            and r["request"]["system"] in SYSTEM_TS.replace('" +\n  "', "")]
    if not hits:
        raise SystemExit(f"no recording for {path} / {question!r}")
    hits.sort(key=lambda r: r["timestamp"])
    return hits[0]["response"]["text"], hits[0]["response"]["modelVersion"]


os.makedirs("public/samples", exist_ok=True)
out = []
for s in SCENES:
    c = cases[s["id"]]
    img = c["image"]
    m = manifest[img]
    questions = [c["scene_q"]] + [p["q"] for p in c["probes"]]
    answers, model = {}, None
    for policy in ("off", "bystanders", "strict"):
        key = ",".join(sorted(k for k, n in m[policy]["hidden"].items() if n))
        for q in questions:
            if f"{key}|{q}" in answers:
                continue
            answers[f"{key}|{q}"], model = answer_for(f"eval/images/{policy}/{img}", q)
    shutil.copyfile(f"eval/images/off/{img}", f"public/samples/{img}")
    out.append({**s, "file": f"samples/{img}", "questions": questions, "answers": answers, "model": model, **licences[img]})
    print(f"{s['id']}: {len(answers)} answers")

json.dump(out, open("public/samples/samples.json", "w", encoding="utf-8"), indent=1, ensure_ascii=False)
print("-> public/samples/samples.json")
