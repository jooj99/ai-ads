import { AsyncLocalStorage } from "node:async_hooks";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Files a trial keeps for people to look at (an ad, a crop of its logo),
 * saved in the run folder (`evals/runs/<run>/attachments/`) and listed on
 * the trial's result, so the viewer can show them and CI's artifact carries
 * them. Subjects and graders call `attach` from anywhere inside the trial.
 */

export type Attachment = { label: string; /** Relative to evals/runs (where the viewer lives). */ path: string };

type TrialFiles = { runDir: string; task: string; trial: number; list: Attachment[] };

const store = new AsyncLocalStorage<TrialFiles>();

export function withAttachments<T>(files: TrialFiles, fn: () => Promise<T>): Promise<T> {
  return store.run(files, fn);
}

/** The running trial's number (1-based), e.g. to pick one of several recorded drafts. */
export function currentTrial(): number {
  return store.getStore()?.trial ?? 1;
}

/** Saves a file for the running trial; returns its path relative to the repo, or null outside a trial. */
export function attach(label: string, bytes: Uint8Array, ext: string): string | null {
  const files = store.getStore();
  if (!files) return null;
  const slug = (s: string) => s.replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase();
  const name = `${slug(files.task)}-${files.trial}-${slug(label)}.${ext}`;
  const dir = path.join(files.runDir, "attachments");
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, name), bytes);
  const runsDir = path.dirname(files.runDir);
  files.list.push({ label, path: path.relative(runsDir, path.join(dir, name)) });
  return path.relative(process.cwd(), path.join(dir, name));
}
