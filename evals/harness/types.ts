/**
 * The eval harness's vocabulary.
 *
 * - **Task**: one test case: fixed input, a subject to run, how many trials,
 *   and the graders that score each trial.
 * - **Trial**: one run of the subject on the task's input, in a fresh context
 *   (its own network log, the task's recording in replay). Model calls under
 *   test run live, so trials of the same task can differ.
 * - **Grader**: scores one aspect of a trial from its outcome and transcript.
 *   Code graders check facts, model graders judge against a rubric, human
 *   graders read a label you gave that exact outcome.
 */

/** What a subject runs: one app function (or a few, in the app's order) on a task's input. */
export type Subject<I, O> = {
  id: string;
  run(input: I): Promise<O>;
};

/** One line of a trial's record: a network read or a model call, in order. */
export type TranscriptEntry =
  | { type: "net"; key: string; source: "replay" | "live" | "recorded" | "missing"; status?: number }
  | { type: "model"; model: string; ms: number; status: number; inputTokens?: number; outputTokens?: number }
  | { type: "log"; level: "warn" | "error"; message: string };

export type Transcript = TranscriptEntry[];

export type GradeStatus = "pass" | "fail" | "pending" | "error";

export type GradeResult = {
  status: GradeStatus;
  /** 0–1; a code grader's pass is 1. */
  score: number;
  /** One line on why, shown in the report. */
  why?: string;
};

export type GraderKind = "code" | "model" | "human";

export type GradeArgs<O> = {
  task: AnyTask;
  outcome: O;
  transcript: Transcript;
  /** Hash of the outcome; human labels are stored under it. */
  outcomeHash: string;
};

export type Grader<O> = {
  id: string;
  kind: GraderKind;
  /** A required grader that fails fails the trial; optional ones only add to the score. */
  required: boolean;
  grade(args: GradeArgs<O>): Promise<GradeResult>;
};

export type Task<I, O> = {
  id: string;
  /** What this task checks, in a sentence. */
  description: string;
  subject: Subject<I, O>;
  input: I;
  /** The site recording (evals/recordings/<name>.json.gz) the trial's web reads replay from. */
  recording?: string;
  trials: number;
  /**
   * regression: should keep passing; CI fails when its pass rate drops below
   * `minPassRate`. capability: a hard case we're working toward; reported, never blocks.
   */
  kind: "regression" | "capability";
  /** Lowest pass rate a regression task may have (default 1: every trial passes). */
  minPassRate?: number;
  graders: Grader<O>[];
};

// Tasks are stored and run together whatever their input and outcome types.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AnyTask = Task<any, any>;

export type TrialResult = {
  task: string;
  trial: number;
  /** pass: every required grader passed; fail: one failed; error: the trial couldn't run fairly. */
  status: "pass" | "fail" | "error";
  error?: string;
  ms: number;
  outcome: unknown;
  /** Hash of the outcome, the key human labels are stored under. */
  outcomeHash: string;
  transcript: Transcript;
  grades: Record<string, GradeResult & { kind: GraderKind; required: boolean }>;
  /** Files the trial kept for people to look at (see harness/attachments.ts). */
  attachments?: { label: string; path: string }[];
};

export type TaskSummary = {
  task: string;
  kind: Task<unknown, unknown>["kind"];
  minPassRate: number;
  trials: number;
  passed: number;
  errored: number;
  passRate: number;
  /** At least one trial passed. */
  passAtK: boolean;
  /** Every trial passed. */
  passAllK: boolean;
  /** Per grader: share of trials it passed (pending ones left out). */
  graders: Record<string, { kind: GraderKind; passRate: number | null; pending: number }>;
  avgMs: number;
  modelCalls: number;
  /** Pass rate in the baseline, when there is one. */
  baseline?: number;
  /** A regression task below its minimum: CI fails on these. */
  blocking: boolean;
};
