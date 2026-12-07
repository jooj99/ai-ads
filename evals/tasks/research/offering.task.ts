import { code, defineTask } from "../../harness/graders";
import { offeringClassifier, type OfferingOutcome } from "../../subjects/research";

/** Goods or services: one Haiku call on the homepage read. Decides which catalog path research takes. */
const tasks = [
  defineTask({
    id: "research/offering/loopycases",
    description: "Classify Loopy Cases (a Shopify phone-case store) as selling goods.",
    subject: offeringClassifier,
    input: { url: "https://www.loopycases.com" },
    recording: "loopycases.com",
    trials: 5,
    kind: "regression",
    graders: [code<OfferingOutcome>("goods", ({ outcome }) => ({ pass: outcome.offering === "goods", why: outcome.reason }))],
  }),
  defineTask({
    id: "research/offering/reconero",
    description: "Classify Reconero (public-safety software sold by demo) as selling services, so research reads its product pages as services.",
    subject: offeringClassifier,
    input: { url: "https://reconero.com" },
    recording: "reconero.com",
    trials: 5,
    kind: "regression",
    minPassRate: 0.8,
    graders: [code<OfferingOutcome>("services", ({ outcome }) => ({ pass: outcome.offering === "services", why: outcome.reason }))],
  }),
];

export default tasks;
