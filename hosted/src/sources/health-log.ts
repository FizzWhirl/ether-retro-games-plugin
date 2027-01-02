// The health page's failure log: recent play, prepare and index failures, grouped by platform, source
// and reason, in one bounded KV value.
//
// **Written where a failure already happens, read only by the owner's page.** Each note is one KV read
// and one write of a value held under {@link MAX_LOG_BYTES}, so the page reads one key and no failure
// costs more than a small rewrite. A group keeps a count, when it was first and last seen, when the
// source it names is tried again (for a skip or a mark that holds it back), and one short sample: a
// game's title or a set's name, never a URL, so no address with a key or a signed query lands here.
//
// **Bounded by groups, age and bytes.** At most {@link MAX_GROUPS} groups, none older than
// {@link MAX_AGE_MS}, the least recently seen dropped first; and the whole value under
// {@link MAX_LOG_BYTES}. Lost increments between two instances writing at once are accepted: the
// counts are a signal for the owner, not a ledger.

import type { KvService } from "../host.ts";

/** The one key the log lives in. */
export const HEALTH_FAILURES_KEY = "health:v1:failures";

/** Groups kept, the least recently seen dropped first. */
export const MAX_GROUPS = 60;
/** A group not seen for this long is dropped. */
export const MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000;
/** The stored value's ceiling, in bytes of its JSON. */
export const MAX_LOG_BYTES = 16 * 1024;
/** A sample's length, in characters. */
export const MAX_SAMPLE = 80;

/** One failure to note. */
export interface FailureNote {
  /** The platform's slug, or "" when the failing call does not know it. */
  platform: string;
  /** What failed: `archive.org`, `Minerva`, `the debrid`, `set index`, … */
  source: string;
  /** Why, as a short fixed phrase: `HTTP 500`, `no playable source`, `failed-prepare mark`. */
  reason: string;
  /** A game's title or a set's name, for the owner to try. Never a URL. */
  sample?: string;
  /** When the source is tried again, for a skip or a mark that holds it back (epoch ms); absent keeps the group's. */
  until?: number;
  /** How many failures this note stands for; 1 when absent. */
  count?: number;
}

/** One group as the page reads it. */
export interface FailureGroup {
  platform: string;
  source: string;
  reason: string;
  count: number;
  first: number;
  last: number;
  until: number | null;
  sample: string;
}

/** A group as stored: `[platform, source, reason, count, first, last, until, sample]`. */
type Stored = [string, string, string, number, number, number, number, string];

function parse(raw: string | null): Stored[] {
  if (raw === null || raw === "") return [];
  try {
    const parsed = JSON.parse(raw) as { e?: unknown } | null;
    if (!Array.isArray(parsed?.e)) return [];
    return parsed.e.filter(
      (entry): entry is Stored =>
        Array.isArray(entry) &&
        entry.length === 8 &&
        typeof entry[0] === "string" &&
        typeof entry[1] === "string" &&
        typeof entry[2] === "string" &&
        [3, 4, 5, 6].every((at) => typeof entry[at] === "number") &&
        typeof entry[7] === "string",
    );
  } catch {
    return [];
  }
}

/** Every kept group, the most recently seen first. */
export async function readFailures(kv: KvService, now: number = Date.now()): Promise<FailureGroup[]> {
  const stored = parse(await kv.get(HEALTH_FAILURES_KEY));
  return stored
    .filter((entry) => now - entry[5] < MAX_AGE_MS)
    .sort((a, b) => b[5] - a[5])
    .map(([platform, source, reason, count, first, last, until, sample]) => ({
      platform,
      source,
      reason,
      count,
      first,
      last,
      until: until > 0 ? until : null,
      sample,
    }));
}

/** The stored value for these groups, within the bounds: newest first, the oldest dropped to fit. */
export function boundedLog(entries: readonly Stored[], now: number): string {
  const kept = entries
    .filter((entry) => now - entry[5] < MAX_AGE_MS)
    .sort((a, b) => b[5] - a[5])
    .slice(0, MAX_GROUPS);
  let text = JSON.stringify({ e: kept });
  while (kept.length > 0 && text.length > MAX_LOG_BYTES) {
    kept.pop();
    text = JSON.stringify({ e: kept });
  }
  return text;
}

function clip(text: string, max: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}

/**
 * Note one or more failures. Never throws: a log that cannot be written must not fail the play, the
 * job or the build that found the failure.
 */
export async function noteFailures(kv: KvService, notes: readonly FailureNote[], now: number = Date.now()): Promise<void> {
  if (notes.length === 0) return;
  try {
    const entries = parse(await kv.get(HEALTH_FAILURES_KEY));
    for (const note of notes) {
      const platform = clip(note.platform, 40);
      const source = clip(note.source, 40);
      const reason = clip(note.reason, 60);
      const sample = note.sample === undefined ? "" : clip(note.sample, MAX_SAMPLE);
      const until = note.until !== undefined && Number.isFinite(note.until) ? note.until : 0;
      const count = Math.max(1, Math.floor(note.count ?? 1));
      const held = entries.find((entry) => entry[0] === platform && entry[1] === source && entry[2] === reason);
      if (held === undefined) {
        entries.push([platform, source, reason, count, now, now, until, sample]);
      } else {
        held[3] += count;
        held[5] = now;
        // A note that says nothing of a retry (a play refused by a mark) leaves the mark's time standing.
        if (note.until !== undefined) held[6] = until;
        if (sample !== "") held[7] = sample;
      }
    }
    await kv.put(HEALTH_FAILURES_KEY, boundedLog(entries, now));
  } catch {
    // The log is advisory; the failure it would have noted is still handled where it happened.
  }
}

/** Note one failure ({@link noteFailures}). */
export async function noteFailure(kv: KvService, note: FailureNote, now: number = Date.now()): Promise<void> {
  await noteFailures(kv, [note], now);
}

/** Drop a source's failures on one platform, once it works again: the page lists what is still wrong. */
export async function clearFailure(kv: KvService, platform: string, source: string, now: number = Date.now()): Promise<void> {
  try {
    const entries = parse(await kv.get(HEALTH_FAILURES_KEY));
    const kept = entries.filter((entry) => entry[0] !== platform || entry[1] !== source);
    if (kept.length < entries.length) await kv.put(HEALTH_FAILURES_KEY, boundedLog(kept, now));
  } catch {
    // As noting one: advisory.
  }
}

/** Which source an HTTP host is, as the page names it. */
export function sourceOfHost(host: string): string {
  const name = host.toLowerCase();
  if (name === "archive.org" || name.endsWith(".archive.org") || name.endsWith(".us.archive.org")) return "archive.org";
  // @full-only
  if (name.includes("minerva")) return "Minerva";
  if (name.endsWith("playstation.net") || name.includes("nopaystation")) return "NoPayStation";
  // @end-full
  if (name.endsWith("github.com") || name.endsWith("githubusercontent.com")) return "GitHub";
  return name;
}

/**
 * The HTTP failures a job's progress line names, one per source and status. Two spellings reach it:
 * `<url> answered <status>`, which the providers write when a request is refused (`ArchiveOrgError`,
 * Minerva's and NoPayStation's fetches), and the host's own `fetchToCache HTTP <status>` fault, which a
 * download's note carries after the archive it named (`<set>/<file>: __ETHER_FAULT__{…}`); the second
 * is archive.org's unless the note names Minerva. Only the source is kept, so a signed URL or a query
 * never reaches the log.
 */
export function httpFailuresIn(text: string): Array<{ source: string; reason: string }> {
  const out = new Map<string, { source: string; reason: string }>();
  const add = (source: string, status: number) => {
    if (status >= 400 && status <= 599) out.set(`${source}|HTTP ${status}`, { source, reason: `HTTP ${status}` });
  };
  for (const note of text.split(" \u00b7 ")) {
    for (const match of note.matchAll(/https?:\/\/([a-z0-9.-]+)[^\s]* answered (\d{3})\b/gi)) add(sourceOfHost(match[1]!), Number(match[2]));
    // @full-only
    for (const match of note.matchAll(/fetchToCache HTTP (\d{3})\b/g)) add(/minerva/i.test(note) ? "Minerva" : "archive.org", Number(match[1]));
    // @end-full
    // @marketplace for (const match of note.matchAll(/fetchToCache HTTP (\d{3})\b/g)) add("archive.org", Number(match[1]));
  }
  return [...out.values()];
}
