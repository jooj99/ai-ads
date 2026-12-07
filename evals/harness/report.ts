import { writeFileSync } from "node:fs";
import path from "node:path";

import type { AnyTask, TaskSummary, TrialResult } from "./types";

/** Pass rate per task id, from an earlier run. */
export type Baseline = Record<string, number>;

export function summarize(tasks: AnyTask[], results: TrialResult[], baseline: Baseline): TaskSummary[] {
  return tasks.map((task) => {
    const trials = results.filter((r) => r.task === task.id);
    const passed = trials.filter((r) => r.status === "pass").length;
    const errored = trials.filter((r) => r.status === "error").length;
    const passRate = trials.length ? passed / trials.length : 0;
    const minPassRate = task.minPassRate ?? 1;

    const graders: TaskSummary["graders"] = {};
    for (const g of task.graders) {
      const grades = trials.map((r) => r.grades[g.id]).filter(Boolean);
      const decided = grades.filter((x) => x.status !== "pending");
      graders[g.id] = {
        kind: g.kind,
        passRate: decided.length ? decided.filter((x) => x.status === "pass").length / decided.length : null,
        pending: grades.length - decided.length,
      };
    }

    return {
      task: task.id,
      kind: task.kind,
      minPassRate,
      trials: trials.length,
      passed,
      errored,
      passRate,
      passAtK: passed > 0,
      passAllK: trials.length > 0 && passed === trials.length,
      graders,
      avgMs: trials.length ? trials.reduce((sum, r) => sum + r.ms, 0) / trials.length : 0,
      modelCalls: trials.reduce((sum, r) => sum + r.transcript.filter((e) => e.type === "model").length, 0),
      baseline: baseline[task.id],
      blocking: task.kind === "regression" && passRate < minPassRate,
    };
  });
}

const pct = (n: number) => `${Math.round(n * 100)}%`;

function delta(s: TaskSummary) {
  if (s.baseline === undefined) return "new";
  const d = Math.round((s.passRate - s.baseline) * 100);
  return d === 0 ? "=" : d > 0 ? `+${d}` : `${d}`;
}

/** Writes summary.json and summary.md into the run folder; returns the markdown. */
export function writeReport(
  runDir: string,
  summaries: TaskSummary[],
  results: TrialResult[],
  { mode, stamp }: { mode: string; stamp: string },
): string {
  writeFileSync(path.join(runDir, "summary.json"), `${JSON.stringify(summaries, null, 2)}\n`);

  const blocking = summaries.filter((s) => s.blocking);
  const lines = [
    "## Evals",
    "",
    blocking.length
      ? `**${blocking.length} regression task${blocking.length === 1 ? "" : "s"} below minimum:** ${blocking.map((s) => `\`${s.task}\``).join(", ")}`
      : "**All regression tasks at or above their minimum.**",
    "",
    `Run ${stamp} · web: ${mode} · ${results.length} trials`,
    "",
    "| Task | Kind | Pass | pass@k | pass^k | vs baseline | Failing graders | Avg time |",
    "|---|---|---|---|---|---|---|---|",
    ...summaries.map((s) => {
      const failing = Object.entries(s.graders)
        .filter(([, g]) => g.passRate !== null && g.passRate < 1)
        .map(([id, g]) => `${id} (${pct(g.passRate!)})`);
      const pending = Object.values(s.graders).reduce((n, g) => n + g.pending, 0);
      const flag = s.blocking ? "❌ " : s.kind === "regression" ? "✅ " : "";
      return `| ${flag}\`${s.task}\` | ${s.kind} | ${s.passed}/${s.trials}${s.errored ? ` (${s.errored} errored)` : ""} | ${
        s.passAtK ? "yes" : "no"
      } | ${s.passAllK ? "yes" : "no"} | ${delta(s)} | ${failing.join(", ") || "–"}${pending ? ` · ${pending} awaiting label` : ""} | ${(
        s.avgMs / 1000
      ).toFixed(1)}s |`;
    }),
  ];

  // Why things failed: the first few reasons per task, so the report is enough to start debugging.
  const problems = summaries.flatMap((s) => {
    // Failing trials, and failing optional graders on passing trials (a judge that errors shouldn't go unseen).
    const trials = results.filter((r) => r.task === s.task);
    const reasons = trials.flatMap((r) =>
      r.error
        ? [`#${r.trial} error: ${r.error}`]
        : Object.entries(r.grades)
            .filter(([, g]) => g.status === "fail" || g.status === "error")
            .map(([id, g]) => `#${r.trial} ${id}: ${g.why ?? g.status}`),
    );
    return reasons.length ? [`- \`${s.task}\``, ...[...new Set(reasons)].slice(0, 6).map((r) => `  - ${r.slice(0, 300)}`)] : [];
  });
  if (problems.length) lines.push("", "<details><summary>Failures</summary>", "", ...problems, "", "</details>");

  const markdown = lines.join("\n");
  writeFileSync(path.join(runDir, "summary.md"), `${markdown}\n`);
  return markdown;
}
