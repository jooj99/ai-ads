import { logoBlends, logoCorrect, logoLooksRight } from "../../graders/ads";
import { defineTask } from "../../harness/graders";
import { adDraft, type AdCase } from "../../subjects/ads";

/**
 * Does a fresh ad draft carry the brand's real logo, sitting on the ad like
 * printed artwork? Each task drafts one ad the app's way and the logo judge
 * grades it (evals/graders/ads.ts). Capability tasks: they report how often
 * drafts get the logo right and never block CI. The cases cover the ways
 * logos go wrong: a small dark wordmark supplied on transparency (Loopy
 * Cases, in a photo scene and on a flat brand color) and a software brand's
 * logo on a type-only ad, where the logo carries more of the design.
 *
 * Drafts are recorded (evals/recordings/ads/); re-record after changing the
 * brief or the logo preparation: npm run eval -- --task ads/ --net record
 */

const loopy: AdCase["brand"] = {
  sourceUrl: "https://www.loopycases.com",
  domain: "loopycases.com",
  name: "Loopy Cases",
  offering: "goods",
  logo: "https://www.loopycases.com/cdn/shop/files/2026-xmas-Loopy-logo-site.png?height=160&v=1795231896",
  colors: [
    { hex: "#8FE8B3", role: "primary" },
    { hex: "#FFFFFF", role: "background" },
    { hex: "#000000", role: "text" },
  ],
  fonts: [
    { family: "Exo2", role: "heading" },
    { family: "Roboto", role: "body" },
  ],
};

const rubyRibbons: AdCase["product"] = {
  id: "15938173075639",
  title: "Ruby Ribbons",
  url: "https://www.loopycases.com/products/ruby-ribbons",
  typeName: "Phone cases",
  description: "Modern, a bit trendy and timeless, yet feminine and playful.",
  images: [
    "https://cdn.shopify.com/s/files/1/0199/7596/files/ribbons-3.jpg?v=1794592458",
    "https://cdn.shopify.com/s/files/1/0199/7596/files/ruby-2.jpg?v=1794548411",
  ],
};

const reconero: AdCase["brand"] = {
  sourceUrl: "https://reconero.com",
  domain: "reconero.com",
  name: "Reconero",
  offering: "services",
  logo: "https://reconero.com/assets/logo.png",
  colors: [
    { hex: "#0A7EA4", role: "primary" },
    { hex: "#0F1720", role: "background" },
    { hex: "#FFFFFF", role: "text" },
  ],
  fonts: [{ family: "Inter", role: "body" }],
};

const shared = { subject: adDraft, trials: 2, kind: "capability" as const, graders: [logoCorrect(), logoBlends(), logoLooksRight] };

const tasks = [
  defineTask({
    ...shared,
    id: "ads/logo/loopycases-scene",
    description: "A photo-scene ad for a Loopy Cases phone case carries the real Loopy logo, printed on the scene without a box.",
    recording: "loopycases.com",
    input: {
      brand: loopy,
      product: rubyRibbons,
      headline: "Your phone, finally hands-free",
      cta: "Shop Ruby Ribbons",
      idea: {
        title: "Out and about",
        style: "scene",
        visual: "product",
        pitch: "The case in use on a busy day out.",
        direction: "Natural daylight street scene, the case held in hand, warm and candid.",
      },
    } satisfies AdCase,
  }),
  defineTask({
    ...shared,
    id: "ads/logo/loopycases-minimal",
    description: "A minimal ad on a flat brand color carries the real Loopy logo directly on the color, without a white or black box.",
    recording: "loopycases.com",
    input: {
      brand: loopy,
      product: rubyRibbons,
      headline: "Hold on to what you love",
      cta: "Shop now",
      idea: {
        title: "Flat mint",
        style: "minimal",
        visual: "product",
        pitch: "The case alone on the brand's mint, big headline.",
        direction: "Solid mint background, the case centered, generous space.",
      },
    } satisfies AdCase,
  }),
  defineTask({
    ...shared,
    id: "ads/logo/reconero-type",
    description: "A type-only ad on Reconero's dark navy carries the real Reconero logo, legible on the dark background.",
    recording: "reconero.com",
    input: {
      brand: reconero,
      headline: "Every record. One system.",
      cta: "Book a demo",
      idea: {
        title: "Bold claim",
        style: "minimal",
        visual: "none",
        pitch: "A confident typographic claim on the brand's dark navy.",
        direction: "Dark navy background, large white headline, the brand blue on the button.",
      },
    } satisfies AdCase,
  }),
];

export default tasks;
