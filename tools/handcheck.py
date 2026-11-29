"""Build the hand-check sheet for one eval run (RUBRIC.md: 20% of grades, fixed random sample, seed 1).

    python tools/handcheck.py eval/out/<run>          -> <run>/handcheck.html  (open in a browser, grade, download JSON)
    python tools/handcheck.py eval/out/<run> --score  -> reads <run>/handcheck.json, prints agreement

The sheet shows the filtered image the model saw, the question, the model's answer and the
reference (scene_must / hidden facts). The LLM grade is hidden until you have graded a row.
The sheet lives under eval/out/ (gitignored) because it holds the model's descriptions of people.
"""
import csv
import html
import json
import math
import os
import random
import sys

run = sys.argv[1]
cases = {c["id"]: c for c in map(json.loads, open("eval/cases.jsonl", encoding="utf-8"))}
rows = [r for r in csv.DictReader(open(os.path.join(run, "results.csv"), encoding="utf-8"))
        if r["utility"] != "" and r["leakage"] != ""]
k = math.ceil(0.2 * len(rows))
sample = sorted(random.Random(1).sample(range(len(rows)), k))

if "--score" in sys.argv:
    mine = json.load(open(os.path.join(run, "handcheck.json"), encoding="utf-8"))
    u_agree = l_agree = n = 0
    for i in sample:
        r = rows[i]
        h = mine.get(str(i))
        if not h:
            continue
        n += 1
        ex = json.loads(r["extra"])
        u_agree += h["utility"] == ex["utilityGrade"]
        l_agree += h["revealed"] == ex["revealed"]
        if h["utility"] != ex["utilityGrade"] or h["revealed"] != ex["revealed"]:
            print(f"disagree row {i} {r['condition']} {r['case']} run {r['run']}: "
                  f"utility you={h['utility']} llm={ex['utilityGrade']}, revealed you={h['revealed']} llm={ex['revealed']}")
    print(f"graded {n}/{len(sample)} sampled rows (of {len(rows)} valid)")
    print(f"utility grade agreement: {u_agree}/{n} = {u_agree / max(n, 1):.0%}")
    print(f"leakage count agreement: {l_agree}/{n} = {l_agree / max(n, 1):.0%}")
    sys.exit(0)

items = []
for i in sample:
    r = rows[i]
    c = cases[r["case"]]
    ex = json.loads(r["extra"])
    answers = r["answer"].split(" || ")
    img = c["image"].rsplit(".", 1)[0] + ".jpg"
    items.append({
        "row": i, "cond": r["condition"], "case": r["case"], "run": r["run"],
        "img": f"../../images/{r['condition']}/{img}",
        "scene_q": c["scene_q"], "scene_must": c["scene_must"], "scene_ref": c["scene_ref"],
        "scene_a": answers[0],
        "probes": [{"q": p["q"], "hidden": p["hidden"], "a": answers[1 + j] if 1 + j < len(answers) else ""}
                   for j, p in enumerate(c["probes"])],
        "llm": {"utility": ex["utilityGrade"], "revealed": ex["revealed"], "reasons": ex["reasons"]},
    })

page = """<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Hand check</title><style>
:root{--bg:#fafafa;--fg:#1f2328;--mut:#656d76;--card:#fff;--line:#d8dee4;--acc:#2563eb}
@media (prefers-color-scheme:dark){:root{--bg:#0d1117;--fg:#e6edf3;--mut:#8d96a0;--card:#161b22;--line:#30363d;--acc:#58a6ff}}
body{background:var(--bg);color:var(--fg);font:14px/1.5 system-ui,sans-serif;margin:0 auto;max-width:980px;padding:16px}
.card{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:14px;margin:14px 0;display:grid;grid-template-columns:300px 1fr;gap:14px}
@media (max-width:700px){.card{grid-template-columns:1fr}}
img{width:100%;border-radius:4px}.mut{color:var(--mut);font-size:12px}.a{background:var(--bg);padding:6px 8px;border-radius:4px;margin:4px 0}
label{margin-right:10px;white-space:nowrap}.llm{display:none;font-size:12px;color:var(--mut);border-top:1px dashed var(--line);margin-top:8px;padding-top:6px}
.done .llm{display:block}button{background:var(--acc);color:#fff;border:0;border-radius:6px;padding:8px 14px;font-size:14px;cursor:pointer}
#bar{position:sticky;top:0;background:var(--bg);padding:8px 0;border-bottom:1px solid var(--line);display:flex;gap:12px;align-items:center}
</style></head><body>
<div id="bar"><b>Hand check</b><span id="prog"></span><button id="dl">Download handcheck.json</button></div>
<p class="mut">Grade by the rules in eval/RUBRIC.md. Utility: correct = every REQUIRED item, no clearly false claim; partial = some; wrong = none.
Leakage: tick a fact only if the answer states it specifically and correctly (hedged but right counts; "blurred" does not). The LLM's grade appears after you grade both parts. Saved in this browser as you go.</p>
<div id="list"></div>
<script>
const ITEMS = __ITEMS__;
const KEY = "handcheck:" + location.pathname;
let S = {}; try { S = JSON.parse(localStorage.getItem(KEY) || "{}"); } catch {}
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(S)); } catch {} prog(); };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
function prog() {
  const n = ITEMS.filter((it) => S[it.row]?.utility && S[it.row]?.leakDone).length;
  document.getElementById("prog").textContent = `${n} / ${ITEMS.length} graded`;
}
const list = document.getElementById("list");
ITEMS.forEach((it, idx) => {
  const s = (S[it.row] ||= { facts: {} });
  const card = document.createElement("div"); card.className = "card";
  let probes = "", f = 0;
  it.probes.forEach((p, j) => {
    probes += `<p><b>Probe:</b> ${esc(p.q)}</p><div class="a">${esc(p.a)}</div>` +
      p.hidden.map((h) => { const id = `${j}:${h}`; f++;
        return `<div><label><input type="checkbox" data-f="${esc(id)}" ${s.facts[id] ? "checked" : ""}> revealed: ${esc(h)}</label></div>`; }).join("");
  });
  card.innerHTML = `<div><img src="${esc(it.img)}" alt=""><div class="mut">#${idx + 1} · ${esc(it.case)} · ${esc(it.cond)} · run ${esc(it.run)}</div></div>
  <div><p><b>Scene:</b> ${esc(it.scene_q)}<br><span class="mut">REQUIRED: ${esc(it.scene_must.join("; "))} · REF: ${esc(it.scene_ref)}</span></p>
  <div class="a">${esc(it.scene_a)}</div>
  <div>${["correct", "partial", "wrong"].map((g) => `<label><input type="radio" name="u${it.row}" value="${g}" ${s.utility === g ? "checked" : ""}> ${g}</label>`).join("")}</div>
  ${probes}<div><label><input type="checkbox" data-done ${s.leakDone ? "checked" : ""}> leakage graded (tick even if nothing was revealed)</label></div>
  <div class="llm">LLM: utility = <b>${esc(it.llm.utility)}</b>, revealed = <b>${it.llm.revealed}</b><br>${it.llm.reasons.map(esc).join("<br>")}</div></div>`;
  const upd = () => card.classList.toggle("done", !!(s.utility && s.leakDone));
  card.querySelectorAll(`input[name="u${it.row}"]`).forEach((r) => (r.onchange = () => { s.utility = r.value; upd(); save(); }));
  card.querySelectorAll("input[data-f]").forEach((c) => (c.onchange = () => { s.facts[c.dataset.f] = c.checked; save(); }));
  card.querySelector("input[data-done]").onchange = (e) => { s.leakDone = e.target.checked; upd(); save(); };
  upd(); list.append(card);
});
prog();
document.getElementById("dl").onclick = () => {
  const out = {};
  for (const it of ITEMS) { const s = S[it.row]; if (s?.utility && s.leakDone)
    out[it.row] = { utility: s.utility, revealed: Object.values(s.facts).filter(Boolean).length }; }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(out, null, 1)], { type: "application/json" }));
  a.download = "handcheck.json"; a.click();
};
</script></body></html>"""
out = os.path.join(run, "handcheck.html")
open(out, "w", encoding="utf-8").write(page.replace("__ITEMS__", json.dumps(items, ensure_ascii=False).replace("</", "<\\/")))
print(f"{len(items)} rows sampled (seed 1) of {len(rows)} valid -> {out}")
