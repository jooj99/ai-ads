import { code } from "../harness/graders";
import type { CatalogOutcome, PageOutcome } from "../subjects/research";

/** Shared code graders for research tasks. */

const host = (url: string) => new URL(url).hostname.replace(/^www\./, "");
const onSite = (url: string, domain: string) => host(url) === domain || host(url).endsWith(`.${domain}`);

export const logoOnSite = (domain: string) =>
  code<PageOutcome>("logo-from-site", ({ outcome }) => ({
    pass: Boolean(outcome.logo && (onSite(outcome.logo, domain) || /cdn\.shopify\.com/.test(outcome.logo))),
    why: outcome.logo ? `logo at ${outcome.logo.slice(0, 120)}` : "no logo",
  }));

export const hasColors = (min: number) =>
  code<PageOutcome>(`colors>=${min}`, ({ outcome }) => ({
    pass: outcome.colors.length >= min,
    why: `${outcome.colors.length} colors: ${outcome.colors.join(" ")}`,
  }));

export const hasFonts = (min: number) =>
  code<PageOutcome>(`fonts>=${min}`, ({ outcome }) => ({
    pass: outcome.fonts.length >= min,
    why: `${outcome.fonts.length} fonts: ${outcome.fonts.join(", ")}`,
  }));

/** Each pattern matches the title of at least one catalog item. */
export const catalogHas = (id: string, patterns: RegExp[]) =>
  code<CatalogOutcome>(id, ({ outcome }) => {
    const missing = patterns.filter((p) => !outcome.items.some((i) => p.test(i.title)));
    return {
      pass: missing.length === 0,
      score: 1 - missing.length / patterns.length,
      why: missing.length ? `missing ${missing.map(String).join(", ")}; got: ${titles(outcome)}` : `found all; got: ${titles(outcome)}`,
    };
  });

/** No catalog item's title matches these (site features, sales, error pages…). */
export const catalogLacks = (id: string, patterns: RegExp[]) =>
  code<CatalogOutcome>(id, ({ outcome }) => {
    const bad = outcome.items.filter((i) => patterns.some((p) => p.test(i.title)));
    return { pass: bad.length === 0, why: bad.length ? `shouldn't be items: ${bad.map((i) => i.title).join(", ")}` : undefined };
  });

/** Every item photo comes from the store's own site or its own CDN (never another brand's). */
export const photosFromSite = (domains: string[]) =>
  code<CatalogOutcome>("photos-from-site", ({ outcome }) => {
    const foreign = outcome.items.flatMap((i) => i.images).filter((src) => !domains.some((d) => onSite(src, d)));
    return { pass: foreign.length === 0, why: foreign.length ? `${foreign.length} photos from elsewhere, e.g. ${foreign[0].slice(0, 120)}` : undefined };
  });

export function titles(outcome: CatalogOutcome, max = 12) {
  const list = outcome.items.slice(0, max).map((i) => i.title);
  return `${list.join(" · ")}${outcome.items.length > max ? ` (+${outcome.items.length - max})` : ""}`;
}
