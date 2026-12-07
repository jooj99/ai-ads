import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

/** Human labels: evals/labels/<task>.json → { [grader]: { [outcomeHash]: label } }. */

export type Label = { pass: boolean; note?: string; labeledAt: string };
type LabelFile = Record<string, Record<string, Label>>;

const LABELS_DIR = path.join(process.cwd(), "evals", "labels");

function fileFor(taskId: string) {
  return path.join(LABELS_DIR, `${taskId.replaceAll("/", "__")}.json`);
}

function readFile(taskId: string): LabelFile {
  const file = fileFor(taskId);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as LabelFile) : {};
}

export function readLabel(taskId: string, graderId: string, hash: string): Label | null {
  return readFile(taskId)[graderId]?.[hash] ?? null;
}

export function writeLabel(taskId: string, graderId: string, hash: string, label: Label) {
  const data = readFile(taskId);
  data[graderId] = { ...data[graderId], [hash]: label };
  mkdirSync(LABELS_DIR, { recursive: true });
  writeFileSync(fileFor(taskId), `${JSON.stringify(data, null, 2)}\n`);
}
