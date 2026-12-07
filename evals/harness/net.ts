import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import dnsPromises from "node:dns/promises";
import { syncBuiltinESMExports } from "node:module";
import path from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import Firecrawl from "@mendable/firecrawl-js";

import type { Transcript } from "./types";

/**
 * Freezes the web for a trial. Research reaches the web in three ways, and
 * each is intercepted while a trial runs:
 *
 * - `fetch` (every `publicFetch` hop: pages, stylesheets, Shopify JSON, logo probes);
 * - DNS (`publicFetch` checks each host resolves to a public address);
 * - the Firecrawl SDK's `scrape` and `map` (it uses axios, not fetch).
 *
 * Modes (EVAL_NET): `replay` (default) answers from the task's recording and
 * logs anything missing, which errors the trial rather than going live;
 * `record` goes live and saves every response into the recording; `live`
 * goes live without saving. Model calls (the AI Gateway) always go live:
 * they are what's under test. They're logged to the transcript.
 */

export type NetMode = "replay" | "record" | "live";

export const RECORDINGS_DIR = path.join(process.cwd(), "evals", "recordings");

type FetchEntry = {
  kind: "fetch";
  url: string;
  status: number;
  headers: [string, string][];
  /** Base64 body. */
  body: string;
};
type FirecrawlEntry = {
  kind: "firecrawl";
  result?: unknown;
  error?: { message: string; status?: number; details?: unknown };
};
type Entry = FetchEntry | FirecrawlEntry;

type RecordingFile = { version: 1; name: string; recordedAt: string; entries: Record<string, Entry> };

/** One site's recorded responses, by request key. */
export class Recording {
  dirty = false;
  constructor(
    readonly name: string,
    readonly entries: Record<string, Entry>,
  ) {}

  static file(name: string) {
    return path.join(RECORDINGS_DIR, `${name}.json.gz`);
  }

  static load(name: string): Recording {
    const file = Recording.file(name);
    if (!existsSync(file)) return new Recording(name, {});
    const data = JSON.parse(gunzipSync(readFileSync(file)).toString("utf8")) as RecordingFile;
    return new Recording(name, data.entries);
  }

  save() {
    if (!this.dirty) return;
    mkdirSync(RECORDINGS_DIR, { recursive: true });
    const sorted = Object.fromEntries(Object.entries(this.entries).sort(([a], [b]) => a.localeCompare(b)));
    const data: RecordingFile = { version: 1, name: this.name, recordedAt: new Date().toISOString(), entries: sorted };
    writeFileSync(Recording.file(this.name), gzipSync(JSON.stringify(data)));
    this.dirty = false;
  }
}

type TrialNet = { mode: NetMode; recording: Recording | null; transcript: Transcript; missing: string[] };

const trialStore = new AsyncLocalStorage<TrialNet>();

/** Runs `fn` as one trial: its web reads go through `recording`, and its transcript collects them. */
export function withTrialNet<T>(net: TrialNet, fn: () => Promise<T>): Promise<T> {
  return trialStore.run(net, fn);
}

/** The running trial's transcript, if any (for logging from anywhere in the trial). */
export function currentTranscript(): Transcript | undefined {
  return trialStore.getStore()?.transcript;
}

/** The running trial's network mode (replay outside a trial). */
export function currentNetMode(): NetMode {
  return trialStore.getStore()?.mode ?? "replay";
}

/**
 * The image model (fal): live in record and live modes, never saved into a
 * site recording (drafts are frozen as images instead, evals/subjects/ads.ts).
 * Under replay nothing should call it.
 */
function isImageModelHost(host: string) {
  return host === "fal.run" || host.endsWith(".fal.run") || host.endsWith(".fal.ai") || host.endsWith(".fal.media");
}

/** Model and judge traffic, which always goes live. */
function isModelHost(host: string) {
  return host.endsWith("vercel.sh") || host.endsWith("vercel.com") || host === "localhost" || host === "127.0.0.1";
}

/** A body larger than this is stored cut short (a stray video, say); research never needs it whole. */
const MAX_BODY = 8 * 1024 * 1024;
/** Any public address: in replay, hosts "resolve" here so `publicFetch`'s check passes without DNS. */
const REPLAY_ADDRESS = "203.0.113.10";

let installed = false;

export function installNet() {
  if (installed) return;
  installed = true;
  patchFetch();
  patchDns();
  patchFirecrawl();
}

function requestKey(method: string, url: string, body?: unknown) {
  const bodyPart = typeof body === "string" && body ? ` #${createHash("sha1").update(body).digest("hex").slice(0, 10)}` : "";
  return `${method.toUpperCase()} ${url}${bodyPart}`;
}

function patchFetch() {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
    const net = trialStore.getStore();
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (!net) return realFetch(input, init);

    if (isModelHost(url.hostname)) {
      const started = Date.now();
      const res = await realFetch(input, init);
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      const model = headers.get("ai-language-model-id") ?? headers.get("ai-model-id") ?? url.pathname;
      const entry = { type: "model" as const, model, ms: Date.now() - started, status: res.status } as Transcript[number] & {
        type: "model";
      };
      net.transcript.push(entry);
      if (!headers.get("ai-language-model-streaming")?.startsWith("true")) {
        // Token counts, when the response says them; never block the caller on this.
        res
          .clone()
          .json()
          .then((json: { usage?: Record<string, unknown> }) => {
            const usage = json?.usage ?? {};
            entry.inputTokens = numberFrom(usage.inputTokens) ?? numberFrom(usage.prompt_tokens);
            entry.outputTokens = numberFrom(usage.outputTokens) ?? numberFrom(usage.completion_tokens);
          })
          .catch(() => {});
      }
      return res;
    }

    const method = init?.method ?? (input instanceof Request ? input.method : "GET");
    // The subject logs each image as one model call (generation time, not each poll).
    if (isImageModelHost(url.hostname) && net.mode !== "replay") return realFetch(input, init);
    const key = requestKey(method, url.href, init?.body);

    if (net.mode === "replay") {
      const entry = net.recording?.entries[key];
      if (!entry || entry.kind !== "fetch") {
        net.missing.push(key);
        net.transcript.push({ type: "net", key, source: "missing" });
        throw new Error(`eval replay: no recording for ${key}`);
      }
      net.transcript.push({ type: "net", key, source: "replay", status: entry.status });
      return responseFrom(entry);
    }

    const res = await realFetch(input, init);
    net.transcript.push({ type: "net", key, source: net.mode === "record" ? "recorded" : "live", status: res.status });
    if (net.mode === "record" && net.recording) {
      const buf = Buffer.from(await res.clone().arrayBuffer());
      net.recording.entries[key] = {
        kind: "fetch",
        url: res.url || url.href,
        status: res.status,
        headers: [...res.headers].filter(([name]) => name !== "set-cookie"),
        body: buf.subarray(0, MAX_BODY).toString("base64"),
      };
      net.recording.dirty = true;
    }
    return res;
  };
}

function responseFrom(entry: FetchEntry): Response {
  const nullBody = entry.status === 204 || entry.status === 304;
  const res = new Response(nullBody ? null : Buffer.from(entry.body, "base64"), {
    status: entry.status,
    headers: entry.headers.filter(([name]) => name !== "content-encoding" && name !== "content-length"),
  });
  Object.defineProperty(res, "url", { value: entry.url });
  return res;
}

function patchDns() {
  const realLookup = dnsPromises.lookup;
  const fakeLookup = (async (hostname: string, options?: unknown) => {
    const net = trialStore.getStore();
    if (net?.mode !== "replay") return (realLookup as (h: string, o?: unknown) => Promise<unknown>)(hostname, options);
    const all = typeof options === "object" && options !== null && (options as { all?: boolean }).all;
    const address = { address: REPLAY_ADDRESS, family: 4 };
    return all ? [address] : address;
  }) as typeof dnsPromises.lookup;
  dnsPromises.lookup = fakeLookup;
  syncBuiltinESMExports();
}

/** Options that don't change what comes back (cache age, timeouts) are left out of the key. */
function firecrawlKey(method: string, url: string, options: unknown) {
  const rest = { ...((options ?? {}) as Record<string, unknown>) };
  delete rest.maxAge;
  delete rest.timeout;
  return `firecrawl.${method} ${url} ${JSON.stringify(rest)}`;
}

function patchFirecrawl() {
  const proto = Firecrawl.prototype as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  for (const method of ["scrape", "map"]) {
    const real = proto[method];
    proto[method] = async function (this: unknown, url: unknown, options: unknown) {
      const net = trialStore.getStore();
      if (!net) return real.call(this, url, options);
      const key = firecrawlKey(method, String(url), options);

      if (net.mode === "replay") {
        const entry = net.recording?.entries[key];
        if (!entry || entry.kind !== "firecrawl") {
          net.missing.push(key);
          net.transcript.push({ type: "net", key, source: "missing" });
          throw new Error(`eval replay: no recording for ${key}`);
        }
        net.transcript.push({ type: "net", key, source: "replay", status: entry.error ? (entry.error.status ?? 500) : 200 });
        if (entry.error) throw Object.assign(new Error(entry.error.message), entry.error);
        return structuredClone(entry.result);
      }

      const source = net.mode === "record" ? "recorded" : "live";
      try {
        const result = await real.call(this, url, options);
        net.transcript.push({ type: "net", key, source, status: 200 });
        if (net.mode === "record" && net.recording) {
          net.recording.entries[key] = { kind: "firecrawl", result };
          net.recording.dirty = true;
        }
        return result;
      } catch (error) {
        const err = error as { message?: string; status?: number; details?: unknown };
        net.transcript.push({ type: "net", key, source, status: err.status ?? 500 });
        // A rate limit is ours, not the site's: don't freeze it into the recording.
        if (net.mode === "record" && net.recording && err.status !== 429) {
          net.recording.entries[key] = {
            kind: "firecrawl",
            error: { message: String(err.message ?? error), status: err.status, details: err.details },
          };
          net.recording.dirty = true;
        }
        throw error;
      }
    };
  }
}

function numberFrom(value: unknown): number | undefined {
  if (typeof value === "number") return value;
  if (typeof value === "object" && value !== null && typeof (value as { total?: unknown }).total === "number")
    return (value as { total: number }).total;
  return undefined;
}
