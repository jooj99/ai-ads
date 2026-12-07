import { readFileSync } from "node:fs";
import path from "node:path";

import { generateText, Output } from "ai";
import sharp from "sharp";
import { z } from "zod";

import { GATEWAY_CACHING } from "@/lib/ai-caching";

import { attach } from "../harness/attachments";
import { human, JUDGE_MODEL } from "../harness/graders";
import type { Grader, GradeArgs, GradeResult } from "../harness/types";
import type { AdDraftOutcome } from "../subjects/ads";

/**
 * The logo judge: a vision model grades the ad's own logo against the real
 * one, on two scales (evals/rubrics/ad-logo.md): is it the real logo, and
 * does it sit on the ad like printed artwork. Two calls per trial:
 *
 * 1. find the logo on the ad (a box, as fractions of the ad);
 * 2. grade a close-up of that area, cut from the full-size draft, beside the
 *    real logo and the whole ad. At the size the whole ad reaches the model,
 *    a small logo is a few pixels tall, too small to compare letterforms.
 *
 * Both graders read one verdict per trial. The close-up is attached to the
 * trial, so the viewer shows what the judge saw.
 */

const RUBRIC = path.join(process.cwd(), "evals", "rubrics", "ad-logo.md");

type Box = { left: number; top: number; right: number; bottom: number };
type LogoVerdict =
  | { kind: "graded"; correct: number; correctWhy: string; blends: number; blendsWhy: string; summary: string; box: Box }
  | { kind: "missing"; why: string }
  | { kind: "error"; why: string };

const fraction = z.number().min(0).max(1);
const locateSchema = z.object({
  found: z.boolean().describe("Whether the ad shows the brand's own logo or wordmark anywhere (not counting one printed on a product)."),
  left: fraction.describe("Left edge of a tight box around the ad's logo, 0 = left edge of the ad."),
  top: fraction.describe("Top edge of the box, 0 = top of the ad."),
  right: fraction.describe("Right edge of the box, 1 = right edge of the ad."),
  bottom: fraction.describe("Bottom edge of the box, 1 = bottom of the ad."),
});
const scale = z.number().int().min(1).max(5);
const verdictSchema = z.object({
  correct_notes: z.string().describe("What matches the real logo and what differs: mark, letters, colors, proportions."),
  correct: scale.describe("Correct score, 1 to 5, from the rubric."),
  blends_notes: z.string().describe("How it sits on the background: box or patch behind it, edges, contrast, size and place."),
  blends: scale.describe("Blends score, 1 to 5, from the rubric."),
  summary: z.string().describe("One sentence for the report."),
});

/** For the model: JPEG, at most `size` on a side; a transparent image goes on grey. */
async function jpeg(bytes: Uint8Array, size: number, flatten = false) {
  const img = sharp(bytes).resize(size, size, { fit: "inside", withoutEnlargement: true });
  return (flatten ? img.flatten({ background: "#9e9e9e" }) : img).jpeg({ quality: 90 }).toBuffer();
}

/** The logo's area of the full-size ad, with room around it to judge the background, enlarged if small. */
async function closeUp(ad: Uint8Array, box: Box) {
  const { width = 0, height = 0 } = await sharp(ad).metadata();
  const w = (box.right - box.left) * width;
  const h = (box.bottom - box.top) * height;
  const pad = Math.max(w, h) * 0.35 + width * 0.03;
  const left = Math.max(0, Math.floor(box.left * width - pad));
  const top = Math.max(0, Math.floor(box.top * height - pad));
  const right = Math.min(width, Math.ceil(box.right * width + pad));
  const bottom = Math.min(height, Math.ceil(box.bottom * height + pad));
  return sharp(ad)
    .extract({ left, top, width: Math.max(1, right - left), height: Math.max(1, bottom - top) })
    .resize({ width: 1024, height: 1024, fit: "inside" })
    .png()
    .toBuffer();
}

async function judgeLogo(outcome: AdDraftOutcome): Promise<LogoVerdict> {
  if (!outcome.logo) return { kind: "error", why: "the brand has no logo file, so there's nothing to compare" };
  try {
    const adBytes = new Uint8Array(readFileSync(outcome.draft));
    const [ad, logo] = await Promise.all([jpeg(adBytes, 1536), jpeg(readFileSync(outcome.logo), 768, true)]);
    const logoParts = [
      { type: "text" as const, text: "The brand's real logo, shown on plain grey only so it's visible (the grey isn't part of it):" },
      { type: "file" as const, data: logo, mediaType: "image/jpeg" },
    ];

    const { output: where } = await generateText({
      model: JUDGE_MODEL,
      providerOptions: GATEWAY_CACHING,
      instructions: "You locate a brand's logo on an ad image precisely.",
      messages: [
        {
          role: "user",
          content: [
            ...logoParts,
            { type: "text", text: "The ad:" },
            { type: "file", data: ad, mediaType: "image/jpeg" },
            { type: "text", text: "Find the ad's own logo or wordmark (its brand mark, not one printed on a product or packaging) and box it tightly. If it shows a version of the logo that's wrong or garbled, box that." },
          ],
        },
      ],
      output: Output.object({ schema: locateSchema }),
    });
    if (!where.found) return { kind: "missing", why: "no logo on the ad" };
    const box = {
      left: Math.min(where.left, where.right),
      top: Math.min(where.top, where.bottom),
      right: Math.max(where.left, where.right),
      bottom: Math.max(where.top, where.bottom),
    };
    const crop = await closeUp(adBytes, box);
    attach("logo close-up (what the judge graded)", crop, "png");

    const { output } = await generateText({
      model: JUDGE_MODEL,
      providerOptions: GATEWAY_CACHING,
      instructions: `You grade the brand logo on ads made by an image model, against a rubric. Be strict and literal: grade only what is shown.\n\n# Rubric\n\n${readFileSync(RUBRIC, "utf8")}`,
      messages: [
        {
          role: "user",
          content: [
            ...logoParts,
            { type: "text", text: "Close-up of the ad around its logo (cut from the full-size ad, enlarged):" },
            { type: "file", data: await jpeg(crop, 1024), mediaType: "image/jpeg" },
            { type: "text", text: "The whole ad, for context:" },
            { type: "file", data: await jpeg(adBytes, 1024), mediaType: "image/jpeg" },
            { type: "text", text: "Grade the ad's logo on both scales." },
          ],
        },
      ],
      output: Output.object({ schema: verdictSchema }),
    });
    return {
      kind: "graded",
      correct: output.correct,
      correctWhy: output.correct_notes,
      blends: output.blends,
      blendsWhy: output.blends_notes,
      summary: output.summary,
      box,
    };
  } catch (error) {
    const err = error as Error & { finishReason?: string };
    return { kind: "error", why: `judge failed: ${err.message.slice(0, 300)}` };
  }
}

// One verdict per trial: each trial's outcome is its own object, and both graders get the same one.
const verdicts = new WeakMap<object, Promise<LogoVerdict>>();
function verdictFor(outcome: AdDraftOutcome) {
  let v = verdicts.get(outcome);
  if (!v) verdicts.set(outcome, (v = judgeLogo(outcome)));
  return v;
}

function scored(passAt: number, pick: (v: Extract<LogoVerdict, { kind: "graded" }>) => [number, string]) {
  return async ({ outcome }: GradeArgs<AdDraftOutcome>): Promise<GradeResult> => {
    const v = await verdictFor(outcome);
    if (v.kind === "error") return { status: "error", score: 0, why: v.why };
    if (v.kind === "missing") return { status: "fail", score: 0, why: `1/5: ${v.why}` };
    const [score, why] = pick(v);
    return { status: score >= passAt ? "pass" : "fail", score: (score - 1) / 4, why: `${score}/5: ${why}` };
  };
}

/** Is the ad's logo the real one? (rubric "Correct"; passes at 4+) */
export const logoCorrect = (passAt = 4): Grader<AdDraftOutcome> => ({
  id: "logo-correct",
  kind: "model",
  required: true,
  grade: scored(passAt, (v) => [v.correct, v.correctWhy]),
});

/** Does it sit on the ad like printed artwork? (rubric "Blends"; passes at 4+) */
export const logoBlends = (passAt = 4): Grader<AdDraftOutcome> => ({
  id: "logo-blends",
  kind: "model",
  required: true,
  grade: scored(passAt, (v) => [v.blends, v.blendsWhy]),
});

/** Your verdict, to check the judge against: label with `npm run eval:label` (it prints the files to open). */
export const logoLooksRight = human<AdDraftOutcome>("logo-looks-right", {
  question: "Is the ad's logo the real one, sitting naturally on the background (no box, halo or garbling)?",
  show: ({ outcome }) =>
    [`Ad: ${path.resolve(outcome.draft)}`, `Real logo (as the model got it): ${outcome.logo ? path.resolve(outcome.logo) : "none"}`, "Or open the trial in evals/runs/index.html."].join("\n"),
});
