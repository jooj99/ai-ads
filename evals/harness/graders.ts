import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import { generateText, Output } from "ai";
import { z } from "zod";

import { GATEWAY_CACHING } from "@/lib/ai-caching";

import { readLabel } from "./labels";
import type { GradeArgs, Grader, GradeResult, Task } from "./types";

/**
 * The three kinds of grader. Each scores one aspect of a trial; a task lists
 * as many as it needs.
 */

export function defineTask<I, O>(task: Task<I, O>): Task<I, O> {
  return task;
}

type CodeCheck<O> = (args: GradeArgs<O>) => boolean | { pass: boolean; why?: string; score?: number };

/** A fact with one right answer, checked in code. */
export function code<O>(id: string, check: CodeCheck<O>, { required = true } = {}): Grader<O> {
  return {
    id,
    kind: "code",
    required,
    async grade(args) {
      const result = check(args);
      const { pass, why, score } = typeof result === "boolean" ? { pass: result, why: undefined, score: undefined } : result;
      return { status: pass ? "pass" : "fail", score: score ?? (pass ? 1 : 0), why };
    },
  };
}

/**
 * The judge model. It's deliberately not a model the subjects use (Haiku for
 * picking, Sonnet for writing), so it doesn't grade its own kind of answer.
 */
export const JUDGE_MODEL = process.env.EVAL_JUDGE_MODEL ?? "anthropic/claude-opus-5.5";

// `reasoning` deliberately has no description: describing it as a place to
// "work through" the rubric reads as a request for the model's own thinking,
// and the judge refuses (finish reason content-filter, empty reply).
const verdictSchema = z.object({
  reasoning: z.string(),
  score: z.number().int().min(1).max(5).describe("1 = fails the rubric, 3 = mixed, 5 = fully meets it."),
  why: z.string().describe("One sentence for the report: the main reason for the score."),
});

/**
 * Judgment against a rubric (evals/rubrics/<name>.md). `show` turns the
 * outcome into what the judge reads; passes at `passAt` or above (1–5).
 */
export function model<O>(
  id: string,
  {
    rubric,
    show,
    passAt = 4,
    required = true,
  }: { rubric: string; show: (args: GradeArgs<O>) => string; passAt?: number; required?: boolean },
): Grader<O> {
  const rubricFile = path.join(process.cwd(), "evals", "rubrics", `${rubric}.md`);
  return {
    id,
    kind: "model",
    required,
    async grade(args): Promise<GradeResult> {
      if (!existsSync(rubricFile)) return { status: "error", score: 0, why: `no rubric at evals/rubrics/${rubric}.md` };
      try {
        const result = await generateText({
          model: JUDGE_MODEL,
          providerOptions: GATEWAY_CACHING,
          instructions: `You grade one output of an ad tool's research against a rubric. Be strict and literal: grade only what is shown, and don't give credit for what might be true.\n\n# Rubric\n\n${readFileSync(rubricFile, "utf8")}`,
          prompt: `Task: ${args.task.description}\n\n${show(args)}`,
          output: Output.object({ schema: verdictSchema }),
        });
        let output: z.infer<typeof verdictSchema>;
        try {
          output = result.output;
        } catch {
          return {
            status: "error",
            score: 0,
            why: `judge gave no verdict (finish: ${result.finishReason}): ${result.text.slice(0, 200) || "empty reply"}`,
          };
        }
        return { status: output.score >= passAt ? "pass" : "fail", score: (output.score - 1) / 4, why: `${output.score}/5: ${output.why}` };
      } catch (error) {
        const err = error as Error & { cause?: { message?: string } };
        const cause = err.cause?.message ? ` (${err.cause.message})` : "";
        return { status: "error", score: 0, why: `judge failed: ${`${err.message}${cause}`.slice(0, 300)}` };
      }
    },
  };
}

/**
 * Your own verdict on this exact outcome. Labels are stored by outcome hash
 * (evals/labels/), so a trial that reproduces a labeled outcome reuses the
 * label; a new outcome is "pending" until you label it with `npm run eval:label`.
 * Pending never fails a trial, so CI can run before anyone has labeled.
 */
export function human<O>(
  id: string,
  { question, show, required = false }: { question: string; show: (args: GradeArgs<O>) => string; required?: boolean },
): Grader<O> & { question: string; show: (args: GradeArgs<O>) => string } {
  return {
    id,
    kind: "human",
    required,
    question,
    show,
    async grade(args): Promise<GradeResult> {
      const label = readLabel(args.task.id, id, args.outcomeHash);
      if (!label) return { status: "pending", score: 0, why: "not labeled yet" };
      return { status: label.pass ? "pass" : "fail", score: label.pass ? 1 : 0, why: label.note || "labeled" };
    },
  };
}
