/**
 * Batch eval.  npm run eval -- [--n 3] [--task eval/task.ts] [--cases eval/cases.jsonl]
 *                             [--conditions eval/conditions.json] [--out eval/out]
 *                             [--record eval/recordings] [--replay eval/recordings]
 *
 * Every case x condition is run N times (temperature 0). Writes to eval/out/<timestamp>/:
 *   results.csv   one row per call
 *   summary.csv   per condition: mean accuracy over runs, min/max run accuracy, latency, cost
 *   meta.json     date, model versions seen, cost estimate, cases file hash + git commit (= preregistration)
 *   chart.svg     always (pure Node);  chart.png too if python + matplotlib are installed
 *
 * The task module (eval/task.ts) says how a case becomes a request and how a reply is scored:
 *   export const schema?: zod schema
 *   export function buildRequest(c: Case, cond: Condition): ChatOptions
 *   export function score(c: Case, r: ChatResult): number   // 0..1
 */
import "dotenv/config";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { chat, type ChatOptions, type ChatResult } from "../llm/chat.ts";
import { directTransport, loadRecordings, Recorder } from "../replay/node.ts";
import { renderBarChartSvg } from "./plot-svg.ts";

export type Case = { id: string; expected: unknown; [k: string]: unknown };
export type Condition = { name: string; provider?: string; model?: string; [k: string]: unknown };
export interface Task {
  schema?: import("zod").ZodType;
  buildRequest(c: Case, cond: Condition): ChatOptions<any> | Promise<ChatOptions<any>>;
  score(c: Case, r: ChatResult<any>): number;
}

const { values: a } = parseArgs({
  options: {
    n: { type: "string", default: "3" },
    task: { type: "string", default: "eval/task.ts" },
    cases: { type: "string", default: "eval/cases.jsonl" },
    conditions: { type: "string", default: "eval/conditions.json" },
    out: { type: "string", default: "eval/out" },
    record: { type: "string", default: "eval/recordings" },
    replay: { type: "string" },
  },
});

const csvCell = (v: unknown) => {
  const s = v === undefined || v === null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csv = (rows: unknown[][]) => rows.map((r) => r.map(csvCell).join(",")).join("\n") + "\n";

function git(args: string[], cwd: string): string | null {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  return r.status === 0 ? r.stdout.trim() : null;
}

async function main() {
  const N = Number(a.n);
  const casesPath = resolve(a.cases!);
  const casesText = await readFile(casesPath, "utf8");
  const cases: Case[] = casesText.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
  const conditions: Condition[] = JSON.parse(await readFile(resolve(a.conditions!), "utf8"));
  const task: Task = await import(pathToFileURL(resolve(a.task!)).href);

  // Preregistration check: cases file must be committed and unchanged.
  const casesDir = dirname(casesPath);
  const commit = git(["log", "-1", "--format=%H %cI", "--", casesPath], casesDir);
  const dirty = git(["status", "--porcelain", "--", casesPath], casesDir);
  const prereg = commit && !dirty ? { commit: commit.split(" ")[0], committedAt: commit.split(" ")[1] } : null;
  if (!prereg) console.warn("WARNING: cases file is not committed (or has local edits) — this run is NOT preregistered.");

  const replayOnly = !!a.replay;
  const transport = directTransport({
    recorder: replayOnly ? null : new Recorder(resolve(a.record!)),
    recordings: replayOnly ? await loadRecordings(resolve(a.replay!)) : undefined,
    replayOnly,
  });

  const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const outDir = resolve(a.out!, stamp);
  await mkdir(outDir, { recursive: true });

  const rows: unknown[][] = [["condition", "case", "run", "score", "error", "model_version", "temperature", "latency_ms", "input_tokens", "output_tokens", "cost_usd", "attempts", "replayed", "answer"]];
  const perRun: Record<string, number[][]> = {}; // condition -> run -> scores
  const lat: Record<string, number[]> = {};
  const models = new Set<string>();
  let totalCost = 0;
  let costUnknown = false;

  for (const cond of conditions) {
    perRun[cond.name] = Array.from({ length: N }, () => []);
    lat[cond.name] = [];
    for (let run = 0; run < N; run++) {
      for (const c of cases) {
        const opts = await task.buildRequest(c, cond);
        const r = await chat(transport, { temperature: 0, jsonSchema: task.schema, ...opts });
        const s = r.error ? 0 : task.score(c, r);
        perRun[cond.name][run].push(s);
        lat[cond.name].push(r.latencyMs);
        if (r.model) models.add(r.model);
        if (r.costUsd === null) costUnknown = true;
        else totalCost += r.costUsd;
        rows.push([cond.name, c.id, run + 1, s, r.error ? `${r.error.code}: ${r.error.message}` : "", r.model, r.temperatureApplied ?? "n/a", r.latencyMs, r.usage.inputTokens, r.usage.outputTokens, r.costUsd?.toFixed(6) ?? "", r.attempts, r.replayed, r.json !== undefined ? JSON.stringify(r.json) : r.text]);
        process.stdout.write(`\r${cond.name}  run ${run + 1}/${N}  case ${c.id}        `);
      }
    }
  }
  process.stdout.write("\n");

  const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);
  const summary = conditions.map((cond) => {
    const runAcc = perRun[cond.name].map(mean);
    return { condition: cond.name, mean: mean(runAcc), min: Math.min(...runAcc), max: Math.max(...runAcc), runs: N, cases: cases.length, meanLatencyMs: Math.round(mean(lat[cond.name])) };
  });

  await writeFile(join(outDir, "results.csv"), csv(rows));
  await writeFile(join(outDir, "summary.csv"), csv([["condition", "mean", "min", "max", "runs", "cases", "mean_latency_ms"], ...summary.map((s) => [s.condition, s.mean.toFixed(4), s.min.toFixed(4), s.max.toFixed(4), s.runs, s.cases, s.meanLatencyMs])]));
  const meta = {
    date: new Date().toISOString(),
    runsPerCondition: N,
    temperature: 0,
    modelVersions: [...models],
    conditions,
    estimatedCostUsd: costUnknown ? `${totalCost.toFixed(4)} + unknown (model missing from core/llm/pricing.ts)` : Number(totalCost.toFixed(4)),
    cases: { file: a.cases, sha256: createHash("sha256").update(casesText).digest("hex"), count: cases.length, preregistered: prereg },
    mode: replayOnly ? `replay from ${a.replay}` : "live",
  };
  await writeFile(join(outDir, "meta.json"), JSON.stringify(meta, null, 2) + "\n");
  await writeFile(join(outDir, "chart.svg"), renderBarChartSvg(summary, `Accuracy by condition (n=${N} runs × ${cases.length} cases)`));

  const py = [process.env.PYTHON, "python", "python3"].filter((p): p is string => !!p).find((p) => spawnSync(p, ["-c", "import matplotlib"], { stdio: "ignore" }).status === 0);
  if (py) {
    const script = join(dirname(fileURLToPath(import.meta.url)), "plot.py");
    spawnSync(py, [script, join(outDir, "summary.csv"), join(outDir, "chart.png")], { stdio: "inherit" });
  }

  console.table(summary.map((s) => ({ ...s, mean: s.mean.toFixed(3), min: s.min.toFixed(3), max: s.max.toFixed(3) })));
  console.log(`models: ${[...models].join(", ")}   est. cost: $${meta.estimatedCostUsd}`);
  console.log(`-> ${outDir}${py ? "" : "  (chart.svg only: python+matplotlib not found)"}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
