import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { withAttachments, type Attachment } from "./attachments";
import { JUDGE_MODEL } from "./graders";
import { currentTranscript, installNet, Recording, withTrialNet, type NetMode } from "./net";
import { summarize, writeReport, type Baseline } from "./report";
import type { AnyTask, GradeResult, GraderKind, Transcript, TrialResult } from "./types";
import { writeViewer, type RunMeta } from "./viewer";

/**
 * Runs eval tasks: each task's trials, each trial's graders, then a report.
 *
 *   npm run eval                          every task, replaying recordings
 *   npm run eval -- --task research/links  tasks whose id starts with this
 *   npm run eval -- --trials 1            override every task's trial count
 *   npm run eval -- --net record          go live and save responses (needs FIRECRAWL_API_KEY)
 *   npm run eval -- --update-baseline     save this run's pass rates as the baseline
 *   npm run eval -- --ci                  exit 1 when a regression task is below its minimum
 *
 * Each run also rebuilds evals/runs/index.html, the results viewer (npm run eval:view rebuilds it alone).
 */

const EVALS = path.join(process.cwd(), "evals");
const BASELINE_FILE = path.join(EVALS, "baseline.json");

const { values: args } = parseArgs({
  options: {
    task: { type: "string" },
    trials: { type: "string" },
    net: { type: "string", default: process.env.EVAL_NET ?? "replay" },
    concurrency: { type: "string" },
    ci: { type: "boolean", default: false },
    "update-baseline": { type: "boolean", default: false },
  },
});

const mode = args.net as NetMode;
if (!["replay", "record", "live"].includes(mode)) throw new Error(`--net must be replay, record or live, not ${mode}`);
// Firecrawl's client is only made when a key is set; under replay no request leaves, so any value will do.
if (mode === "replay" && !process.env.FIRECRAWL_API_KEY) process.env.FIRECRAWL_API_KEY = "replay-only";
// Firecrawl's free plan allows ~15 requests a minute: record one trial at a time.
const concurrency = Number(args.concurrency ?? (mode === "record" ? 1 : 4));

installNet();
patchConsole();

async function loadTasks(): Promise<AnyTask[]> {
  const dir = path.join(EVALS, "tasks");
  const files = readdirSync(dir, { recursive: true })
    .map(String)
    .filter((f) => f.endsWith(".task.ts"))
    .sort();
  const tasks: AnyTask[] = [];
  for (const file of files) {
    const mod = (await import(path.join(dir, file))) as { default?: AnyTask | AnyTask[] };
    const exported = mod.default;
    if (!exported) throw new Error(`${file} has no default export`);
    tasks.push(...(Array.isArray(exported) ? exported : [exported]));
  }
  const ids = new Set<string>();
  for (const t of tasks) {
    if (ids.has(t.id)) throw new Error(`two tasks have the id ${t.id}`);
    ids.add(t.id);
  }
  return args.task ? tasks.filter((t) => t.id.startsWith(args.task!)) : tasks;
}

function runTrial(task: AnyTask, trial: number, recording: Recording | null, runDir: string): Promise<TrialResult> {
  const attachments: Attachment[] = [];
  return withAttachments({ runDir, task: task.id, trial, list: attachments }, async () => {
    const result = await runTrialInner(task, trial, recording);
    return attachments.length ? { ...result, attachments } : result;
  });
}

async function runTrialInner(task: AnyTask, trial: number, recording: Recording | null): Promise<TrialResult> {
  const transcript: Transcript = [];
  const net = { mode, recording, transcript, missing: [] as string[] };
  const started = Date.now();
  let outcome: unknown = null;
  let error: string | undefined;
  await withTrialNet(net, async () => {
    try {
      outcome = await task.subject.run(structuredClone(task.input));
    } catch (e) {
      error = (e as Error).message;
    }
  });
  const ms = Date.now() - started;
  const outcomeHash = createHash("sha1").update(JSON.stringify(outcome)).digest("hex").slice(0, 16);

  // A trial that read something the recording doesn't have isn't a fair run: re-record the site.
  if (net.missing.length) {
    const missing = [...new Set(net.missing)];
    error = `not in recording "${task.recording}" (re-record with --net record): ${missing.slice(0, 3).join(" | ")}${missing.length > 3 ? ` (+${missing.length - 3} more)` : ""}`;
  }

  const grades: TrialResult["grades"] = {};
  if (!error) {
    await Promise.all(
      task.graders.map(async (g) => {
        let result: GradeResult;
        try {
          result = await g.grade({ task, outcome, transcript, outcomeHash });
        } catch (e) {
          result = { status: "error", score: 0, why: (e as Error).message };
        }
        grades[g.id] = { ...result, kind: g.kind as GraderKind, required: g.required };
      }),
    );
  }

  const failed = Object.values(grades).some((g) => g.required && (g.status === "fail" || g.status === "error"));
  return {
    task: task.id,
    trial,
    status: error ? "error" : failed ? "fail" : "pass",
    error,
    ms,
    outcome,
    outcomeHash,
    transcript,
    grades,
  };
}

async function pool<T>(jobs: (() => Promise<T>)[], limit: number): Promise<T[]> {
  const results: T[] = new Array(jobs.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, jobs.length) }, async () => {
      while (next < jobs.length) {
        const i = next++;
        results[i] = await jobs[i]();
      }
    }),
  );
  return results;
}

async function main() {
  const tasks = await loadTasks();
  if (!tasks.length) throw new Error(`no tasks match ${args.task ?? "(all)"}`);

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const runDir = path.join(EVALS, "runs", stamp);
  mkdirSync(runDir, { recursive: true });
  const resultsFile = path.join(runDir, "results.jsonl");

  const recordings = new Map<string, Recording>();
  const recordingFor = (name?: string) => {
    if (!name) return null;
    if (!recordings.has(name)) recordings.set(name, Recording.load(name));
    return recordings.get(name)!;
  };

  const jobs = tasks.flatMap((task) => {
    const trials = args.trials ? Number(args.trials) : task.trials;
    return Array.from({ length: trials }, (_, i) => async () => {
      const result = await runTrial(task, i + 1, recordingFor(task.recording), runDir);
      appendFileSync(resultsFile, `${JSON.stringify(result)}\n`);
      const failing = Object.entries(result.grades)
        .filter(([, g]) => g.status === "fail" || g.status === "error")
        .map(([id]) => id);
      console.log(
        `${result.status.padEnd(5)} ${task.id} #${result.trial} (${(result.ms / 1000).toFixed(1)}s)${
          result.error ? `: ${result.error.slice(0, 200)}` : failing.length ? `: ${failing.join(", ")}` : ""
        }`,
      );
      if (mode === "record") recordingFor(task.recording)?.save();
      return result;
    });
  });

  console.log(`Running ${tasks.length} tasks, ${jobs.length} trials (net: ${mode}, concurrency ${concurrency})\n`);
  const results = await pool(jobs, concurrency);
  for (const r of recordings.values()) r.save();

  const baseline: Baseline = existsSync(BASELINE_FILE) ? JSON.parse(readFileSync(BASELINE_FILE, "utf8")) : {};
  const summaries = summarize(tasks, results, baseline);
  const markdown = writeReport(runDir, summaries, results, { mode, stamp });
  writeFileSync(path.join(runDir, "meta.json"), `${JSON.stringify(runMeta(stamp, tasks), null, 2)}\n`);
  console.log(`\n${markdown}\nFull results: ${path.relative(process.cwd(), runDir)}`);
  try {
    console.log(`Viewer: ${path.relative(process.cwd(), writeViewer())}`);
  } catch (error) {
    // The viewer is a convenience: never fail a run (or CI) over it.
    console.log(`Viewer not rebuilt: ${(error as Error).message}`);
  }

  if (args["update-baseline"]) {
    const next: Baseline = { ...baseline };
    for (const s of summaries) next[s.task] = Number(s.passRate.toFixed(2));
    writeFileSync(BASELINE_FILE, `${JSON.stringify(next, null, 2)}\n`);
    console.log("Baseline updated.");
  }

  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
  if (args.ci && summaries.some((s) => s.blocking)) process.exitCode = 1;
}

/** What the viewer shows about a run besides its results: how it ran and on which code. */
function runMeta(stamp: string, tasks: AnyTask[]): RunMeta {
  const git = (...gitArgs: string[]) => {
    try {
      return execFileSync("git", gitArgs, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return undefined;
    }
  };
  const commit = git("rev-parse", "--short", "HEAD");
  return {
    stamp,
    mode,
    commit,
    dirty: commit ? Boolean(git("status", "--porcelain")) : undefined,
    judgeModel: tasks.some((t) => t.graders.some((g) => g.kind === "model")) ? JUDGE_MODEL : undefined,
    taskFilter: args.task,
    trialsOverride: args.trials ? Number(args.trials) : undefined,
    descriptions: Object.fromEntries(tasks.map((t) => [t.id, t.description])),
  };
}

/**
 * The app logs degraded paths with console.warn/error ("firecrawl scrape
 * failed", "link picking failed"); inside a trial those go to its transcript too.
 */
function patchConsole() {
  for (const level of ["warn", "error"] as const) {
    const real = console[level].bind(console);
    console[level] = (...parts: unknown[]) => {
      const message = parts.map((p) => (p instanceof Error ? p.message : typeof p === "string" ? p : JSON.stringify(p))).join(" ");
      currentTranscript()?.push({ type: "log", level, message: message.slice(0, 500) });
      if (process.env.EVAL_VERBOSE) real(...parts);
    };
  }
}

main().catch((error) => {
  console.log(error);
  process.exit(1);
});
