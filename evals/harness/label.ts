import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline/promises";

import { readLabel, writeLabel } from "./labels";
import type { AnyTask, Grader, TrialResult } from "./types";

/**
 * Label pending human-graded trials from the latest run:
 *
 *   npm run eval:label
 *
 * For each trial whose outcome you haven't labeled, shows what the task's
 * human grader shows and asks its question: y (pass), n (fail), s (skip),
 * q (quit). Labels go to evals/labels/ by outcome hash; commit them, and
 * the next run (and CI) reuses them for any trial with the same outcome.
 */

type HumanGrader = Grader<unknown> & { question: string; show: (args: unknown) => string };

const EVALS = path.join(process.cwd(), "evals");

async function main() {
  const runs = readdirSync(path.join(EVALS, "runs")).sort();
  const latest = runs.at(-1);
  if (!latest) throw new Error("no runs yet: run `npm run eval` first");
  const results = readFileSync(path.join(EVALS, "runs", latest, "results.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as TrialResult);

  const tasks = new Map<string, AnyTask>();
  const dir = path.join(EVALS, "tasks");
  for (const file of readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith(".task.ts"))) {
    const mod = (await import(path.join(dir, file))) as { default: AnyTask | AnyTask[] };
    for (const t of [mod.default].flat()) tasks.set(t.id, t);
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const seen = new Set<string>();
  let labeled = 0;
  for (const r of results) {
    const task = tasks.get(r.task);
    if (!task) continue;
    for (const g of task.graders.filter((g): g is HumanGrader => g.kind === "human")) {
      const key = `${r.task}|${g.id}|${r.outcomeHash}`;
      if (seen.has(key) || readLabel(r.task, g.id, r.outcomeHash)) continue;
      seen.add(key);
      console.log(`\n=== ${r.task} #${r.trial} · ${g.id} ===\n`);
      console.log(g.show({ task, outcome: r.outcome, transcript: r.transcript, outcomeHash: r.outcomeHash }));
      const answer = (await rl.question(`\n${g.question} [y/n/s/q] `)).trim().toLowerCase();
      if (answer === "q") break;
      if (answer !== "y" && answer !== "n") continue;
      const note = (await rl.question("Note (optional): ")).trim();
      writeLabel(r.task, g.id, r.outcomeHash, { pass: answer === "y", note: note || undefined, labeledAt: new Date().toISOString() });
      labeled++;
    }
  }
  rl.close();
  console.log(`\nLabeled ${labeled}. Re-run \`npm run eval\` to see them in the report.`);
}

main().catch((error) => {
  console.log(error);
  process.exit(1);
});
