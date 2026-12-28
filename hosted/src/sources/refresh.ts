// Is a pinned source still the one we ingested?
//
// Ingest is per platform and resumable, but nothing was asking *which* platforms
// changed. Re-downloading 97 sources to find out costs more than the ingest: a PS2
// dump is tens of megabytes and a Hasheous zip is read one member per host call.
//
// Both source families publish a strong validator, measured 2026-11-15:
//
//   raw.githubusercontent.com  etag: "762be830…" (a content hash), cache-control 300
//   hasheous.org               etag: "6qE9W5MT…", last-modified, cache-control 604800
//
// So freshness is a HEAD: one small request per platform, no body, and the ETag
// decides. That is 97 cheap calls rather than a re-ingest, which is what makes a
// scheduled check affordable at all.
//
// Two refusals worth stating, because they are how a freshness check lies:
//
//   * **An absent validator is not "unchanged".** A source that stops sending an
//     ETag is reported as `unknown`, and the caller re-ingests it. Treating silence
//     as "no change" means a platform silently stops being updated for years.
//   * **The fingerprint is what we *observed*, not what we assumed.** It is stored
//     only after a successful ingest, so a failed ingest cannot mark a version as
//     current and skip it forever.

import type { Host } from "../host.ts";

/**
 * What we know about a source's current version.
 *
 * `etag` and `lastModified` are the server's own words; `size` is the fallback for
 * a source that sends neither, and it is weak — a change that preserves length and
 * date goes unseen. That is why `unknown` exists rather than guessing.
 */
export interface Fingerprint {
  etag: string;
  lastModified: string;
  size: number | null;
}

export type Freshness = "unchanged" | "changed" | "unknown";

/** The KV key holding one platform's last-ingested fingerprint. */
export function fingerprintKey(slug: string): string {
  return `refresh:v1:print:${slug}`;
}

function headerOf(headers: Record<string, string>, name: string): string {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === wanted) return value.trim();
  }
  return "";
}

/** A fingerprint from a HEAD response. Absent validators stay empty, not invented. */
export function fingerprintOf(headers: Record<string, string>): Fingerprint {
  const length = headerOf(headers, "content-length");
  return {
    etag: headerOf(headers, "etag").replace(/^W\//, ""),
    lastModified: headerOf(headers, "last-modified"),
    size: /^\d+$/.test(length) ? Number(length) : null,
  };
}

/**
 * Compare what the server says now with what we ingested.
 *
 * A strong ETag is decisive. Without one, a Last-Modified plus length is accepted
 * but not trusted to prove *sameness*: a changed body with the same date and length
 * would be missed, which is rare enough to accept and worth knowing about.
 */
export function compare(previous: Fingerprint | null, current: Fingerprint): Freshness {
  if (!previous) return "changed"; // never ingested: treat as new
  if (current.etag && previous.etag) return current.etag === previous.etag ? "unchanged" : "changed";
  if (current.lastModified && previous.lastModified && current.size !== null && previous.size !== null) {
    return current.lastModified === previous.lastModified && current.size === previous.size
      ? "unchanged"
      : "changed";
  }
  // Nothing comparable: say so. The caller re-ingests rather than assuming.
  return "unknown";
}

/** The result for one platform. */
export interface Check {
  slug: string;
  freshness: Freshness;
  /** The server's answer, for storage after a successful ingest. */
  current: Fingerprint;
  /** Why it could not be checked, when it could not. */
  detail?: string;
}

/**
 * Ask each source, cheaply, whether it has moved.
 *
 * `HEAD` rather than a conditional `GET`: a conditional GET on a dump that *has*
 * changed would download all of it to learn one header, and the check is supposed to
 * cost less than the ingest it avoids.
 */
export class Refresher {
  private readonly host: Host;
  private readonly headers: Record<string, string>;

  constructor(host: Host, headers: Record<string, string> = {}) {
    this.host = host;
    this.headers = headers;
  }

  /** One platform's current fingerprint, or the reason we could not get it. */
  async print(url: string): Promise<{ print: Fingerprint } | { detail: string }> {
    let response;
    try {
      response = await this.host.http.fetch({ method: "HEAD", url, headers: this.headers });
    } catch (caught) {
      return { detail: caught instanceof Error ? caught.message : String(caught) };
    }
    if (response.status >= 400) return { detail: `${url} answered ${response.status}` };
    // A server that refuses HEAD (405, or a 200 with no headers worth having) is
    // not a server we can check, and saying so beats reporting "unchanged".
    const print = fingerprintOf(response.headers);
    if (!print.etag && !print.lastModified) return { detail: `${url} sends no etag or last-modified` };
    return { print };
  }

  /**
   * Which of these platforms changed.
   *
   * Order is preserved so the caller re-ingests in pinned order, and a failure to
   * check one platform does not stop the rest.
   *
   * **The sweep is concurrent, because sequential does not fit the route.** Measured
   * 2026-11-15 against live archive.org: one HEAD averages **418 ms**, and there are
   * **73** platforms with a source, so a sequential sweep projects to **30.5 s**. That was the
   * whole budget of the route that first ran it (`/ether/sync`, 30 s, since deleted), and it is
   * still most of a heartbeat slice spent before a single platform is ingested or published.
   *
   * At `CHECK_CONCURRENCY` the same sweep is **~3.8 s**, which leaves the rest of the
   * budget for the work the sync exists to do. The bound is deliberately small: these
   * are 73 requests to one host, and the platform survey already observed
   * rate-limiting behaviour, so it is not a licence for 73 parallel connections.
   *
   * An address several platforms share, as those from the built catalogue do, is asked once.
   */
  async changed(
    sources: ReadonlyArray<{ slug: string; url: string }>,
    stored: (slug: string) => Promise<Fingerprint | null>,
  ): Promise<Check[]> {
    const out: Check[] = new Array<Check>(sources.length);
    let next = 0;
    const asked = new Map<string, ReturnType<Refresher["print"]>>();

    // A small worker pool rather than `Promise.all`: `Promise.all` would open one
    // connection per source at once, which is the rate-limit shape we are avoiding.
    const worker = async (): Promise<void> => {
      for (;;) {
        const index = next;
        next += 1;
        const source = sources[index];
        if (source === undefined) return;

        const asking = asked.get(source.url) ?? this.print(source.url);
        asked.set(source.url, asking);
        const answer = await asking;
        if ("detail" in answer) {
          out[index] = {
            slug: source.slug,
            freshness: "unknown",
            current: { etag: "", lastModified: "", size: null },
            detail: answer.detail,
          };
          continue;
        }
        const freshness = compare(await stored(source.slug), answer.print);
        out[index] = { slug: source.slug, freshness, current: answer.print };
      }
    };

    const workers = Math.min(CHECK_CONCURRENCY, Math.max(1, sources.length));
    await Promise.all(Array.from({ length: workers }, () => worker()));
    return out;
  }
}

/**
 * How many platform checks run at once.
 *
 * Sized from the measurement above: 8-way turns a 30.5 s sequential sweep into ~3.8 s.
 * Higher would fit more comfortably still but multiplies the request rate against a
 * single host for no benefit the budget needs.
 */
export const CHECK_CONCURRENCY = 8;

/** Store a fingerprint, but only after the ingest it describes succeeded. */
export async function remember(
  kv: { put(key: string, value: string): void | Promise<void> },
  slug: string,
  print: Fingerprint,
): Promise<void> {
  await kv.put(fingerprintKey(slug), JSON.stringify(print));
}

/** Read a platform's stored fingerprint, or null when it was never ingested. */
export async function recalled(
  kv: { get(key: string): string | null | Promise<string | null> },
  slug: string,
): Promise<Fingerprint | null> {
  const raw = await kv.get(fingerprintKey(slug));
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<Fingerprint>;
    return {
      etag: typeof parsed.etag === "string" ? parsed.etag : "",
      lastModified: typeof parsed.lastModified === "string" ? parsed.lastModified : "",
      size: typeof parsed.size === "number" ? parsed.size : null,
    };
  } catch {
    return null; // an unreadable fingerprint means "not known", which re-ingests
  }
}
