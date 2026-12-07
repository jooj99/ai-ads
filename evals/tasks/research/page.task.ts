import { code, defineTask } from "../../harness/graders";
import { pageRead, type PageOutcome } from "../../subjects/research";
import { hasColors, hasFonts, logoOnSite } from "../../graders/research";

/**
 * Homepage read: brand extractor + HTML gaps + navbar. No model call, so one
 * trial is enough: under replay the outcome is the same every time, and a
 * change means our code changed.
 */
const tasks = [
  defineTask({
    id: "research/page/loopycases",
    description: "Read Loopy Cases' homepage: real logo, brand colors and fonts, navbar.",
    subject: pageRead,
    input: { url: "https://www.loopycases.com" },
    recording: "loopycases.com",
    trials: 1,
    kind: "regression",
    graders: [
      code<PageOutcome>("real-logo", ({ outcome }) => outcome.hasRealLogo),
      logoOnSite("loopycases.com"),
      hasColors(2),
      hasFonts(1),
      code<PageOutcome>("navbar-read", ({ outcome }) => /ALL CASES/i.test(outcome.navigation)),
    ],
  }),
  defineTask({
    id: "research/page/reconero",
    description: "Read Reconero's homepage: real logo, colors and fonts, and the JavaScript-built navbar.",
    subject: pageRead,
    input: { url: "https://reconero.com" },
    recording: "reconero.com",
    trials: 1,
    kind: "regression",
    graders: [
      code<PageOutcome>("real-logo", ({ outcome }) => outcome.hasRealLogo),
      hasColors(2),
      hasFonts(1),
    ],
  }),
];

export default tasks;
