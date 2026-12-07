import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import type { TaskSummary, TrialResult } from "./types";

/**
 * The results viewer: one self-contained page (evals/runs/index.html) with
 * every recent run embedded, so it opens from disk or from CI's artifact with
 * no server. The page itself is evals/harness/viewer.html; this fills in the data.
 */

/** What run.ts records about a run besides its results (meta.json). */
export type RunMeta = {
  stamp: string;
  mode: string;
  commit?: string;
  dirty?: boolean;
  judgeModel?: string;
  taskFilter?: string;
  trialsOverride?: number;
  /** Task id → its description, for the task page. */
  descriptions?: Record<string, string>;
};

type ViewerRun = {
  id: string;
  meta: Partial<RunMeta>;
  summaries: TaskSummary[];
  results: TrialResult[];
};

const EVALS = path.join(process.cwd(), "evals");
const RUNS = path.join(EVALS, "runs");
const TEMPLATE = path.join(EVALS, "harness", "viewer.html");
const MARKER = "/*__EVAL_DATA__*/null";
/** Older runs drop off the page so it stays quick to open; their folders stay. */
const MAX_RUNS = 50;

function loadRun(id: string): ViewerRun | null {
  const dir = path.join(RUNS, id);
  const summaryFile = path.join(dir, "summary.json");
  // No summary yet: the run is still going, or crashed before reporting.
  if (!existsSync(summaryFile)) return null;
  const summaries = JSON.parse(readFileSync(summaryFile, "utf8")) as TaskSummary[];

  const resultsFile = path.join(dir, "results.jsonl");
  const results = existsSync(resultsFile)
    ? readFileSync(resultsFile, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as TrialResult)
    : [];

  const metaFile = path.join(dir, "meta.json");
  let meta: Partial<RunMeta>;
  if (existsSync(metaFile)) meta = JSON.parse(readFileSync(metaFile, "utf8"));
  else {
    // Runs from before meta.json: the network mode is only in the markdown report.
    const md = existsSync(path.join(dir, "summary.md")) ? readFileSync(path.join(dir, "summary.md"), "utf8") : "";
    meta = { stamp: id, mode: /web: (\w+)/.exec(md)?.[1] };
  }
  return { id, meta, summaries, results };
}

/** Writes evals/runs/index.html from the runs on disk; returns its path. */
export function writeViewer(): string {
  const ids = existsSync(RUNS)
    ? readdirSync(RUNS, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort()
        .slice(-MAX_RUNS)
    : [];
  const runs = ids
    .map(loadRun)
    .filter((r): r is ViewerRun => r !== null)
    .reverse();

  const template = readFileSync(TEMPLATE, "utf8");
  if (!template.includes(MARKER)) throw new Error(`viewer.html is missing the ${MARKER} marker`);
  // Embedded in a <script>: escape "<" so scraped text like "</script>" can't end it early.
  const data = JSON.stringify({ generatedAt: new Date().toISOString(), runs })
    .replace(/</g, "\\u003c")
    .replaceAll("\u2028", "\\u2028")
    .replaceAll("\u2029", "\\u2029");
  const out = path.join(RUNS, "index.html");
  writeFileSync(out, template.replace(MARKER, () => data));
  return out;
}
