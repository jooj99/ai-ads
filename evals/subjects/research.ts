import { findSiteProducts, findSiteServices, pickSiteLinks, pickerCandidates, sharedPhotoCleanup } from "@/lib/research/catalog";
import type { LinkPicks } from "@/lib/research/links";
import { classifyOffering } from "@/lib/research/offering";
import { firecrawlClient, researchPage, type PageResearch } from "@/lib/research/page";
import { detectShopify, fetchShopifyCatalog } from "@/lib/research/shopify";
import type { Offering, Product } from "@/lib/research/types";

import type { Subject } from "../harness/types";

/**
 * Research subjects. Each calls the app's own research functions in the
 * order the research steps (lib/research/steps.ts) do, minus the database:
 * the steps' session only stores what these return. Inputs pin everything
 * upstream of the thing under test (e.g. the link picker gets the offering
 * as given, not classified), so a trial measures one decision.
 */

type SiteInput = { url: string };

async function readHomepage(url: string): Promise<PageResearch> {
  const page = await researchPage(firecrawlClient(), new URL(url));
  if (!page) throw new Error(`couldn't read ${url}`);
  return page;
}

// --- homepage read (no model: deterministic under replay) ----------------------

export type PageOutcome = {
  source: PageResearch["source"];
  siteName?: string;
  logo?: string;
  logoVia?: string;
  hasRealLogo: boolean;
  colors: string[];
  fonts: string[];
  navigation: string;
  layoutLinks: { text: string; url: string; area: string }[];
};

export const pageRead: Subject<SiteInput, PageOutcome> = {
  id: "research.page",
  async run({ url }) {
    const page = await readHomepage(url);
    return {
      source: page.source,
      siteName: page.siteName,
      logo: page.logo,
      logoVia: page.logoVia,
      hasRealLogo: page.hasRealLogo,
      colors: page.colors.map((c) => c.hex),
      fonts: page.fonts.map((f) => f.family),
      navigation: page.navigation,
      layoutLinks: page.layoutLinks,
    };
  },
};

// --- goods or services (one Haiku call) ----------------------------------------

export type OfferingOutcome = { isShopify: boolean; offering: Offering; reason: string };

export const offeringClassifier: Subject<SiteInput, OfferingOutcome> = {
  id: "research.offering",
  async run({ url }) {
    const target = new URL(url);
    const [store, page] = await Promise.all([detectShopify(target), readHomepage(url)]);
    const { offering, reason } = await classifyOffering({
      domain: target.hostname.replace(/^www\./, ""),
      page,
      isShopify: Boolean(store),
    });
    return { isShopify: Boolean(store), offering, reason };
  },
};

// --- link picker (one Haiku call) ------------------------------------------------

export type LinksOutcome = { candidates: number; picks: LinkPicks | null };

export const linkPicker: Subject<SiteInput & { offering: Offering }, LinksOutcome> = {
  id: "research.links",
  async run({ url, offering }) {
    const page = await readHomepage(url);
    const target = new URL(url);
    const candidates = pickerCandidates(target, page).length;
    const picks = await pickSiteLinks({ url: target, page, offering });
    return { candidates, picks };
  },
};

// --- catalog: picker + page reads (Haiku + Firecrawl's extraction) ---------------

export type CatalogItemOutcome = Pick<Product, "id" | "title" | "url" | "productType" | "images"> & {
  description?: string;
};
export type CatalogOutcome = {
  from: "shopify" | "pages";
  offering: Offering;
  picked: { offerings: string[]; indexes: string[] } | null;
  items: CatalogItemOutcome[];
};

/** Titles of error pages, which are never items (same rule as loadCatalog). */
const ERROR_TITLE = /^(404|403|500|page not found|not found|access denied|forbidden|error|oops)\b/i;

export const catalog: Subject<SiteInput & { offering: Offering }, CatalogOutcome> = {
  id: "research.catalog",
  async run({ url, offering }) {
    const target = new URL(url);
    const store = await detectShopify(target);

    let items: Product[];
    let picked: LinkPicks | null = null;
    let from: CatalogOutcome["from"];
    if (store && offering === "goods") {
      from = "shopify";
      items = (await fetchShopifyCatalog(store)).products;
    } else {
      from = "pages";
      const fc = firecrawlClient();
      if (!fc) throw new Error("FIRECRAWL_API_KEY isn't set");
      const page = await readHomepage(url);
      picked = await pickSiteLinks({ url: target, page, offering });
      if (offering === "services") {
        const retail = store ? await fetchShopifyCatalog(store).catch(() => null) : null;
        items = await findSiteServices(fc, target, page, retail?.products.flatMap((p) => p.images) ?? [], picked);
      } else {
        items = await findSiteProducts(fc, target, page, picked);
      }
      items = items.filter((i) => !ERROR_TITLE.test(i.title.trim()));
      const changed = sharedPhotoCleanup(items, page);
      items = items.map((i) => (changed.has(i.id) ? { ...i, images: changed.get(i.id)! } : i));
    }

    return {
      from,
      offering,
      picked: picked && {
        offerings: picked.offerings.map((l) => l.url),
        indexes: picked.indexes.map((l) => l.url),
      },
      items: items.map((i) => ({
        id: i.id,
        title: i.title,
        url: i.url,
        productType: i.productType,
        description: i.description?.slice(0, 300),
        images: i.images,
      })),
    };
  },
};
