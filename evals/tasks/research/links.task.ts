import { code, defineTask } from "../../harness/graders";
import { linkPicker, type LinksOutcome } from "../../subjects/research";

/**
 * Link picker: one Haiku call sorts the homepage's links into offering,
 * index and audience pages. The offering is given, so only the picker is under test.
 */

const paths = (outcome: LinksOutcome, kind: "offerings" | "indexes") =>
  (outcome.picks?.[kind] ?? []).map((l) => new URL(l.url).pathname.replace(/\/$/, ""));

const tasks = [
  defineTask({
    id: "research/links/reconero",
    description: "Pick Reconero's three product pages (Intelligence, RMS, CAD) from its JavaScript-built navbar, and nothing else.",
    subject: linkPicker,
    input: { url: "https://reconero.com", offering: "services" },
    recording: "reconero.com",
    trials: 5,
    kind: "regression",
    minPassRate: 0.8,
    graders: [
      code<LinksOutcome>("picked-all-products", ({ outcome }) => {
        const picked = paths(outcome, "offerings");
        const missing = ["/intelligence", "/rms", "/cad"].filter((p) => !picked.includes(p));
        return { pass: missing.length === 0, why: missing.length ? `missed ${missing.join(", ")}; picked ${picked.join(", ") || "nothing"}` : undefined };
      }),
      code<LinksOutcome>("no-company-pages", ({ outcome }) => {
        const wrong = [...paths(outcome, "offerings"), ...paths(outcome, "indexes")].filter((p) =>
          /^\/(about|contact|careers|blog|news|privacy|terms|login|demo)/.test(p),
        );
        return { pass: wrong.length === 0, why: wrong.length ? `picked ${wrong.join(", ")}` : undefined };
      }),
    ],
  }),
  defineTask({
    id: "research/links/loopycases",
    description: "Pick Loopy Cases' permanent product pages and categories, not its sales and gift guides.",
    subject: linkPicker,
    input: { url: "https://www.loopycases.com", offering: "goods" },
    recording: "loopycases.com",
    trials: 5,
    kind: "capability",
    graders: [
      code<LinksOutcome>("found-pages", ({ outcome }) => ({
        pass: paths(outcome, "offerings").length + paths(outcome, "indexes").length >= 2,
        why: `offerings ${paths(outcome, "offerings").join(", ")}; indexes ${paths(outcome, "indexes").join(", ")}`,
      })),
      code<LinksOutcome>("no-sales-pages", ({ outcome }) => {
        const all = [...(outcome.picks?.offerings ?? []), ...(outcome.picks?.indexes ?? [])];
        const sales = all.filter((l) => /gift|deal|sale|markdown|black.?friday|cyber|holiday|new.?release|lookbook/i.test(`${l.text} ${l.url}`));
        return { pass: sales.length === 0, why: sales.length ? `picked ${sales.map((l) => l.text || l.url).join(", ")}` : undefined };
      }),
    ],
  }),
];

export default tasks;
