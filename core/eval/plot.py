"""matplotlib version of the eval chart. Called by run.ts when python + matplotlib exist.
Usage: python plot.py summary.csv chart.png
"""
import csv
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402

src, dst = sys.argv[1], sys.argv[2]
with open(src, newline="", encoding="utf8") as f:
    rows = list(csv.DictReader(f))

names = [r["condition"] for r in rows]
mean = [float(r["mean"]) for r in rows]
lo = [m - float(r["min"]) for m, r in zip(mean, rows)]
hi = [float(r["max"]) - m for m, r in zip(mean, rows)]
runs, cases = rows[0]["runs"], rows[0]["cases"]

fig, ax = plt.subplots(figsize=(6.4, 3.8), dpi=150)
ax.bar(names, mean, color="#3b6fd8", width=0.55, yerr=[lo, hi], capsize=6, ecolor="#1c1f24")
for i, m in enumerate(mean):
    ax.text(i, min(m + hi[i] + 0.03, 1.02), f"{m * 100:.0f}%", ha="center", fontsize=9)
ax.set_ylim(0, 1.08)
ax.yaxis.set_major_formatter(matplotlib.ticker.PercentFormatter(1.0))
ax.set_title(f"Accuracy by condition (n={runs} runs × {cases} cases)", loc="left", fontsize=11)
ax.spines[["top", "right"]].set_visible(False)
ax.grid(axis="y", color="#e6e8eb")
ax.set_axisbelow(True)
fig.text(0.01, 0.01, "Bar = mean across runs; whisker = min–max run.", fontsize=7, color="#6b7280")
fig.tight_layout()
fig.savefig(dst)
print(f"wrote {dst}")
