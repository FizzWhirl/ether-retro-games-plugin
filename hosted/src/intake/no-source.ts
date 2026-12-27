// A job's "found no source" verdict for one game, so the plays after it are refused, not held (#3).
//
// Read and written by the resolve route and `prepare-item` (`routes/kinds.ts`).

import type { Host } from "../host.ts";
import { nextWait, waitWords } from "../sources/retry-wait.ts";
import { safeJson } from "./request.ts";

/**
 * How long a job's "no source" verdict refuses a game's plays.
 *
 * As long as Ether holds one download (`maxDownloadWait`, `frontendadapter/media_wait.go`): a held
 * request then sees one job for a game no source has, and its next resolve is refused, where it was
 * answered pending and the job run again about every half minute until the wait ran out. Short
 * enough that a source gained since is found by the next play after it; a change of sources lifts the
 * verdict at once (`sources` in the record). A job that met a failure that may pass (a busy server, a
 * full cache) gives no verdict at first, then one for a wait that grows (`nextWait`, ADR-0119).
 */
export const NO_SOURCE_MS = 30 * 60 * 1000;

/**
 * Where a game's verdict is kept: by platform, the part's SHA-1 and its name. The name too, because
 * the job looks for a copy by name, so another game's file with the same digest was not looked for.
 */
export function noSourceKey(platformSlug: string, part: { rom: string; sha1: string }): string {
  return `nosource:v2:${platformSlug}:${part.sha1}:${part.rom}`;
}

/**
 * The owner's sources as a verdict depends on them: the providers turned on and the indexer choice.
 * A verdict recorded under other sources says nothing about these, so it is not believed.
 */
export function sourcesPrint(enabled: readonly string[] | undefined, indexers: unknown): string {
  return JSON.stringify({ enabled: [...(enabled ?? [])].sort(), indexers: indexers ?? null });
}

/** What a finished job records when it left no verified file. */
interface NoSourceRecord {
  at: number;
  /** Until when plays are refused. */
  until: number;
  /** How many jobs in a row met a failure that may pass; 0 for a search that ran whole and found nothing. */
  tries: number;
  sources: string;
  /** The job's own account of what it tried, for the refusal's reason. */
  note: string;
}

/**
 * Record that a job for this game finished and found no source, `passing` when it met a failure that
 * may pass. Answers until when plays are refused.
 */
export async function rememberNoSource(host: Host, key: string, sources: string, note: string, passing: boolean, now: number = Date.now()): Promise<number> {
  const before = passing ? readVerdict(await host.kv.get(key)) : null;
  const wait = passing ? nextWait(before?.sources === sources ? before : null, now, NO_SOURCE_MS) : { until: now + NO_SOURCE_MS, tries: 0 };
  await host.kv.put(key, JSON.stringify({ at: now, ...wait, sources, note: note.slice(0, 400) } satisfies NoSourceRecord));
  return wait.until;
}

function readVerdict(raw: string | null): NoSourceRecord | null {
  const record = raw === null ? null : (safeJson(raw) as Partial<NoSourceRecord> | null);
  if (typeof record?.at !== "number" || typeof record.until !== "number" || typeof record.tries !== "number" || typeof record.sources !== "string") return null;
  return { at: record.at, until: record.until, tries: record.tries, sources: record.sources, note: typeof record.note === "string" ? record.note : "" };
}

/** Forget a game's verdict: its job found a source. */
export async function forgetNoSource(host: Host, key: string): Promise<void> {
  await host.kv.delete(key);
}

/**
 * The reason a play is refused, or null to answer as before. Only a verdict that still stands and was
 * recorded under the same sources counts; one that has lapsed, or was made under other sources, is
 * deleted, so the play goes to the job again. A lapsed one that counts failures in a row is kept for the
 * next failure to follow.
 */
export async function noSourceVerdict(host: Host, key: string, sources: string, now: number = Date.now()): Promise<string | null> {
  const raw = await host.kv.get(key);
  if (raw === null) return null;
  const record = readVerdict(raw);
  if (record === null || now >= record.until || now < record.at || record.sources !== sources) {
    if (record === null || record.tries === 0 || record.sources !== sources) await host.kv.delete(key);
    return null;
  }
  const minutes = Math.max(1, Math.round((now - record.at) / 60_000));
  return (
    `a job looked for this game ${minutes} minute${minutes === 1 ? "" : "s"} ago and found no source` +
    `${record.note ? ` (${record.note})` : ""}; it is looked for again in ${waitWords(record.until - now)}, or as soon as the sources change`
  );
}
