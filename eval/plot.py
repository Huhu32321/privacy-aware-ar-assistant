"""Privacy/utility trade-off: one point per policy, x = leakage, y = utility (mean, min-max whiskers).
Run automatically by core/eval/run.ts as: python eval/plot.py OUT_DIR
"""
import csv
import os
import sys

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt  # noqa: E402
from matplotlib.ticker import PercentFormatter  # noqa: E402

out_dir = sys.argv[1]
with open(os.path.join(out_dir, "summary.csv"), newline="", encoding="utf8") as f:
    rows = list(csv.DictReader(f))

by = {}
for r in rows:
    if r["mean"]:
        by.setdefault(r["condition"], {})[r["metric"]] = r
pts = [(c, m["leakage"], m["utility"]) for c, m in by.items() if "leakage" in m and "utility" in m]
if not pts:
    sys.exit(0)

COLORS = {"off": "#d0454c", "bystanders": "#f0a030", "strict": "#3fb68b"}
LABELS = {"off": "Off", "bystanders": "Protect bystanders", "strict": "Strict"}
# label offsets (points): bystanders and strict sit close together, so one goes above and one below
OFFSETS = {"off": (-10, 10), "bystanders": (10, 8), "strict": (10, -14)}

fig, ax = plt.subplots(figsize=(5.6, 4.4), dpi=150)
for name, lk, ut in pts:
    x, y = float(lk["mean"]), float(ut["mean"])
    xerr = [[x - float(lk["min"])], [float(lk["max"]) - x]]
    yerr = [[y - float(ut["min"])], [float(ut["max"]) - y]]
    color = COLORS.get(name, "#3b6fd8")
    ax.errorbar(x, y, xerr=xerr, yerr=yerr, fmt="o", ms=9, color=color, ecolor=color, capsize=4, lw=1.2)
    ax.annotate(LABELS.get(name, name), (x, y), textcoords="offset points", xytext=OFFSETS.get(name, (9, 7)), fontsize=9,
                ha="right" if OFFSETS.get(name, (9, 7))[0] < 0 else "left")

ax.set_xlim(-0.03, 1.03)
ax.set_ylim(-0.03, 1.08)
ax.xaxis.set_major_formatter(PercentFormatter(1.0))
ax.yaxis.set_major_formatter(PercentFormatter(1.0))
ax.set_xlabel("Leakage: hidden facts the model still revealed (lower is better)")
ax.set_ylabel("Utility: scene question score (higher is better)")
r0 = next(iter(by.values()))["utility"]
ax.set_title(f"Privacy vs. utility per policy (n={r0['runs']} runs × {r0['cases']} images)", loc="left", fontsize=10)
ax.grid(color="#e6e8eb")
ax.set_axisbelow(True)
ax.spines[["top", "right"]].set_visible(False)
fig.text(0.01, 0.01, "Point = mean across runs; whiskers = min–max run. Graded blind by a text-only LLM.", fontsize=6.5, color="#6b7280")
fig.tight_layout()
path = os.path.join(out_dir, "tradeoff.png")
fig.savefig(path)
print(f"wrote {path}")
