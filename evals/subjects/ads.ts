import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";

import { createFalClient } from "@fal-ai/client";
import sharp from "sharp";

import { colorUse, logoPng } from "@/lib/ads/brand-assets";
import { buildAdBrief, ideaVisual } from "@/lib/ads/brief";
import { AD_MODEL, falCredentials, falImage } from "@/lib/ads/render";
import type { IdeaDirection } from "@/lib/agent/tools";
import type { BrandKit, CatalogItem } from "@/lib/research/types";

import { attach, currentTrial } from "../harness/attachments";
import { currentNetMode, currentTranscript, RECORDINGS_DIR } from "../harness/net";
import type { Subject } from "../harness/types";

/**
 * Ad subjects. `adDraft` makes an ad's first image the way the app does
 * (lib/ads/generate.ts `prepareAd` + `draftAd`), minus the database and
 * Storage: the app's own brief (lib/ads/brief.ts), its logo preparation
 * (`logoPng`) and color swatches, sent to Nano Banana Pro on fal.
 *
 * The image model is frozen like the web: `record` draws a new draft and
 * saves it under evals/recordings/ads/, keyed by a hash of everything the
 * model gets (prompt, rules, logo, swatches, product photo URLs); `replay`
 * (the default, and CI) reuses the saved drafts, so only the graders run
 * live; `live` draws without saving. A brief that changed has no draft yet:
 * the trial errors, asking to re-record. Record several trials for variety:
 * trial n replays draft n.
 *
 * Not covered: product notes (`ensureProductNotes`, a vision call per
 * product) and the check-and-repair rounds after the draft.
 */

export const ADS_DIR = path.join(RECORDINGS_DIR, "ads");

export type AdCase = {
  /** The brand, as research would leave it (only what the brief reads). */
  brand: Pick<BrandKit, "sourceUrl" | "domain" | "name" | "tagline" | "logo" | "colors" | "fonts" | "offering" | "valueProposition" | "voice">;
  /** The product the ad shows (or is about); omit for a type-only ad about the brand. */
  product?: Pick<CatalogItem, "id" | "title" | "url" | "description" | "images" | "typeName">;
  headline: string;
  cta: string;
  idea: IdeaDirection;
};

export type AdDraftOutcome = {
  /** The draft, relative to the repo (a recording under replay, the run's attachment under live). */
  draft: string;
  /** The logo exactly as the model got it, relative to the repo; null when the brand has none that loads. */
  logo: string | null;
  briefHash: string;
  style: string;
  visual: string;
  headline: string;
  cta: string;
};

const sha = (data: string | Uint8Array, n = 12) => createHash("sha256").update(data).digest("hex").slice(0, n);
const rel = (file: string) => path.relative(process.cwd(), file);

/** Recorded drafts for a brief, in the order they were drawn. */
function recordedDrafts(briefHash: string): string[] {
  if (!existsSync(ADS_DIR)) return [];
  return readdirSync(ADS_DIR)
    .filter((f) => f.startsWith(`draft-${briefHash}-`) && f.endsWith(".webp"))
    .sort((a, b) => Number(a.match(/-(\d+)\.webp$/)?.[1]) - Number(b.match(/-(\d+)\.webp$/)?.[1]))
    .map((f) => path.join(ADS_DIR, f));
}

/** A solid square per color, as the app sends them (lib/ads/brand-assets.ts `swatchImages`). */
function swatchPng(hex: string) {
  return sharp({ create: { width: 256, height: 256, channels: 3, background: hex } }).png().toBuffer();
}

export const adDraft: Subject<AdCase, AdDraftOutcome> = {
  id: "ads.draft",
  async run(input) {
    const kit: BrandKit = { ...input.brand, logoCandidates: [], productTypes: [], products: [] };

    // The logo as the app prepares it (the fetch replays from the site's recording).
    const logo = kit.logo ? await logoPng(kit.logo) : null;
    let logoFile: string | null = null;
    if (logo) {
      logoFile = path.join(ADS_DIR, `logo-${sha(logo)}.png`);
      if (!existsSync(logoFile)) {
        mkdirSync(ADS_DIR, { recursive: true });
        writeFileSync(logoFile, logo);
      }
    }

    // The brief with stand-in image URLs (the real ones are fal uploads that
    // change every time), so the hash only changes when the inputs do.
    const colors = kit.colors.filter((c) => /^#[0-9a-f]{6}$/i.test(c.hex)).slice(0, 6);
    const swatches = colors.map((c) => ({ url: `eval:swatch-${c.hex.toUpperCase()}`, hex: c.hex.toUpperCase(), role: c.role, use: colorUse(c.role) }));
    const brief = buildAdBrief({
      kit,
      headline: input.headline,
      cta: input.cta,
      products: input.product ? [{ ...input.product }] : [],
      logoUrl: logo ? "eval:logo" : undefined,
      swatches,
      idea: input.idea,
    });
    const briefHash = sha(
      JSON.stringify({ system: brief.systemPrompt, prompt: brief.prompt, images: brief.imageUrls, logo: logo ? sha(logo) : null, model: AD_MODEL }),
    );

    const mode = currentNetMode();
    const trial = currentTrial();
    let draftFile: string;
    if (mode === "replay") {
      const drafts = recordedDrafts(briefHash);
      if (!drafts.length) {
        throw new Error(`no recorded draft for this brief (${briefHash}): its prompt or inputs changed. Re-record with --net record (needs FALAI_KEY; each draft costs a fal image)`);
      }
      draftFile = drafts[(trial - 1) % drafts.length];
    } else {
      const credentials = falCredentials();
      if (!credentials) throw new Error("drawing a draft needs FALAI_KEY");
      const fal = createFalClient({ credentials });
      const upload = (bytes: Buffer) => fal.storage.upload(new Blob([new Uint8Array(bytes)], { type: "image/png" }));
      const uploaded = new Map<string, string>();
      if (logo) uploaded.set("eval:logo", await upload(logo));
      for (const s of swatches) uploaded.set(s.url, await upload(await swatchPng(s.hex)));
      const imageUrls = brief.imageUrls.map((u) => uploaded.get(u) ?? u);

      const started = Date.now();
      const image = await falImage({ systemPrompt: brief.systemPrompt, prompt: brief.prompt, imageUrls });
      currentTranscript()?.push({ type: "model", model: AD_MODEL, ms: Date.now() - started, status: 200 });
      // Full size at high quality, like the app's working copies.
      const webp = await sharp(image.bytes).webp({ quality: 92 }).toBuffer();
      if (mode === "record") {
        mkdirSync(ADS_DIR, { recursive: true });
        // Trial n is draft n (replay reads them back the same way); re-recording replaces them.
        draftFile = path.join(ADS_DIR, `draft-${briefHash}-${trial}.webp`);
        writeFileSync(draftFile, webp);
      } else {
        draftFile = path.join(process.cwd(), attach("draft", webp, "webp") ?? path.join(ADS_DIR, `live-${briefHash}.webp`));
      }
    }

    // What the viewer shows: the ad, and the logo the model was given.
    const draft = readFileSync(draftFile);
    attach("ad", await sharp(draft).resize({ height: 1280, withoutEnlargement: true }).webp({ quality: 82 }).toBuffer(), "webp");
    if (logo) attach("logo given to the model", logo, "png");

    return {
      draft: rel(draftFile),
      logo: logoFile ? rel(logoFile) : null,
      briefHash,
      style: input.idea.style ?? "scene",
      visual: ideaVisual(input.idea),
      headline: input.headline,
      cta: input.cta,
    };
  },
};
