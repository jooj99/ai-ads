import { defineTask, human, model } from "../../harness/graders";
import { catalog, type CatalogOutcome } from "../../subjects/research";
import { catalogHas, catalogLacks, photosFromSite, titles } from "../../graders/research";

/** What the judge and you see of a catalog: each item's title, page and opening description. */
const showCatalog = ({ outcome }: { outcome: CatalogOutcome }) =>
  [
    `Read from: ${outcome.from} (business sells ${outcome.offering})`,
    outcome.picked && `Pages the link picker chose: ${outcome.picked.offerings.join(", ") || "none"}`,
    "",
    `Catalog (${outcome.items.length} items):`,
    ...outcome.items.slice(0, 40).map(
      (i, n) => `${n + 1}. ${i.title}${i.productType ? ` [${i.productType}]` : ""} (${i.url})${i.description ? `\n   ${i.description.slice(0, 200)}` : ""}${i.images.length ? `\n   ${i.images.length} photo(s)` : ""}`,
    ),
  ]
    .filter((line) => line !== null)
    .join("\n");

const tasks = [
  defineTask({
    id: "research/catalog/reconero",
    description:
      "Build Reconero's catalog: its products are Reconero RMS (records), Reconero CAD (dispatch) and Intelligence, not features like CJIS hosting, NIBRS validation, migration or exports.",
    subject: catalog,
    input: { url: "https://reconero.com", offering: "services" },
    recording: "reconero.com",
    trials: 3,
    kind: "regression",
    minPassRate: 0.66,
    graders: [
      catalogHas("has-products", [/\bRMS\b|records/i, /\bCAD\b|dispatch/i, /intelligence/i]),
      catalogLacks("no-features-as-products", [/CJIS|NIBRS|migration|export|hosting|compliance/i]),
      photosFromSite(["reconero.com"]),
      model<CatalogOutcome>("judge-offerings", { rubric: "catalog-offerings", show: showCatalog, required: false }),
      human<CatalogOutcome>("would-advertise", {
        question: "Is this the catalog you'd want ads made from?",
        show: showCatalog,
      }),
    ],
  }),
  defineTask({
    id: "research/catalog/loopycases",
    description: "Load Loopy Cases' catalog from Shopify: many real products, each with the store's own photos.",
    subject: catalog,
    input: { url: "https://www.loopycases.com", offering: "goods" },
    recording: "loopycases.com",
    trials: 1,
    kind: "regression",
    graders: [
      catalogHas("has-cases", [/case/i]),
      photosFromSite(["loopycases.com", "cdn.shopify.com"]),
      model<CatalogOutcome>("judge-offerings", {
        rubric: "catalog-offerings",
        show: (args) => `${showCatalog(args)}\n\n(First 40 of ${args.outcome.items.length}: ${titles(args.outcome, 0)})`,
        required: false,
      }),
    ],
  }),
];

export default tasks;
