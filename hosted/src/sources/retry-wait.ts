// How long a copy that could not be fetched is left alone, by one rule for every place that remembers
// it (ADR-0119): a one-file game's verdict (`intake/no-source.ts`), a zipped set's mark
// (`intake/set-state.ts`), a listed CHD or archive (`remote-streams.ts`) and a disc's own archive
// (`whole-archive.ts`).
//
// **A failure that may pass is not a verdict about the copy.** A busy server, a locked database, a full
// cache or a dropped connection says nothing about the file, so it is tried again at once, then after a
// wait that grows. What was read and found wrong keeps its own, longer verdict.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * The wait after each failure in a row. The first is none: Ether is still holding the download, and its
 * next resolve starts the job again, so one bad answer costs the player seconds and not a failed download.
 * The last is a day, for a copy that never answers. A caller whose own verdict stands for less passes that
 * as the longest wait, so a failure that may pass is never held against a game for longer than a miss is.
 */
export const RETRY_WAITS_MS: readonly number[] = [0, 2 * MINUTE, 10 * MINUTE, 30 * MINUTE, 2 * HOUR, 8 * HOUR, 24 * HOUR];

/** How long after a wait ends the next failure still counts as following it. */
export const RETRY_MEMORY_MS = 24 * HOUR;

/** A failure remembered: how many in a row, and until when nothing asks again. */
export interface RetryWait {
  tries: number;
  until: number;
}

/** The wait after another failure, given the one remembered before it, and no longer than `longest`. */
export function nextWait(before: RetryWait | null | undefined, now: number, longest: number = Infinity): RetryWait {
  const tries = before !== null && before !== undefined && now - before.until < RETRY_MEMORY_MS ? before.tries + 1 : 1;
  return { tries, until: now + Math.min(longest, RETRY_WAITS_MS[Math.min(tries, RETRY_WAITS_MS.length) - 1]!) };
}

// **Whole phrases of Ether's and Go's, each read at the pin** (`docs/upstream/contract.md`, "The errors a
// plugin is handed"). A job's note names files too, so no phrase here is one a title could hold: `Time Out`
// and `Quotation` once read as failures.

/** A fixed limit of the owner's: the same file is refused every time, so it is a verdict. */
const OVER_LIMIT = /exceeds library cache quota|plugins: data exceeds size limit|exceeds size grant|blobcache: blob exceeds quota: (?:size|partial|stream)/;

/** Ether could not do it now: its database, its cache or its own time, whatever was asked of it. */
const PASSING_HOST = new RegExp(
  [
    String.raw`database is locked|SQLITE_(?:BUSY|LOCKED)`,
    // The cache is full now, or the copy was evicted while it was being read.
    "plugins: storage quota exceeded(?!: (?:archive member|fetch size|blobcache))",
    "blobcache: (?:quota reached|blob exceeds quota(?!: (?:size|partial|stream))|blob not found|cache closed)",
    String.raw`plugins: (?:rate limit exceeded|plugin is busy|host service unavailable(?!: secret))|"code":"rate_limited"`,
    "context deadline exceeded|context canceled|host call timed out",
    // Until the owner answers what Ether asks them, once.
    "the server owner has not allowed copying another source plugin's files",
    // The machine's own disk or file table is full (`blobcache: write temp: …`).
    "no space left on device|too many open files",
  ].join("|"),
);

/** The server or the way to it failed. In an archive already held, an early end is damage instead. */
const PASSING_FETCH = new RegExp(
  [
    // Ether's own fetch, and the providers' words for a refused request (`httpFailuresIn`).
    String.raw`\bfetchToCache HTTP (?:408|425|429|5\d\d)\b|https?:\/\/\S+ answered (?:HTTP )?(?:408|425|429|5\d\d)\b`,
    String.raw`plugins: request failed: \S+ (?:network error|canceled)`,
    // A body that broke off reaches the plugin in Go's words, not Ether's.
    String.raw`read tcp \S+|connection (?:reset by peer|refused)|broken pipe|i\/o timeout|unexpected EOF|(?:^|: |"message":")EOF(?:$|"| ·)`,
    String.raw`stream error: stream ID \d+|http2: |tls: `,
    // A range whose file is not the one the download began with: the server changed it, or another copy has other validators.
    "plugins: could not verify the file range",
  ].join("|"),
);

/** Whether a failure's words name something that may pass, rather than something about the file. */
export function mayPass(words: string): boolean {
  return PASSING_HOST.test(words) || PASSING_FETCH.test(words);
}

/** Whether a failure is a fixed limit of the owner's, which the same file meets every time. */
export function isOverLimit(caught: unknown): boolean {
  return OVER_LIMIT.test(wordsOf(caught));
}

/** An archive's own faults: Ether's refusals of its layout, and the decoders' (`zip:`, `flate:`, …). */
const DAMAGED = /plugins: (?:invalid|split|encrypted|unsupported|unsafe|inconsistent|archive|ZIP|RAR)\b|\b(?:zip|sevenzip|rardecode|flate|zlib|bzip2|lzma2?|xz|zstd|brotli|lz4|ppmd|aes7z|bcj2): |checksum error|unexpected EOF|(?:^|: |"message":")EOF(?:$|")/;

/**
 * What a failure to open or extract from an archive **already held** says: `limit` and `damaged` are about
 * the archive, whose bytes never change, so they are verdicts; `passing` is about Ether now; and `unknown`
 * is tried again a few times only (`noteUnread`).
 */
export function archiveFailure(caught: unknown): "limit" | "damaged" | "passing" | "unknown" {
  const words = wordsOf(caught);
  if (isOverLimit(caught)) return "limit";
  if (PASSING_HOST.test(words)) return "passing";
  return DAMAGED.test(words) ? "damaged" : "unknown";
}

/** A damaged archive's words in a note: Go's for data that ends early are a broken download's too (`mayPass`). */
export function damageWords(words: string): string {
  return words.replace(/\b(?:unexpected )?EOF\b/g, "its data ends too soon");
}

/** An error that says Ether's in the plugin's own words, and still carries Ether's (`explainArchiveRefusal`). */
export class RewordedError extends Error {
  readonly from: unknown;
  constructor(message: string, from: unknown) {
    super(message);
    this.from = from;
  }
}

function wordsOf(caught: unknown): string {
  if (caught instanceof RewordedError) return wordsOf(caught.from);
  return caught instanceof Error ? caught.message : String(caught);
}

/** Whether a failed fetch says the file is no longer at its address: a verdict, kept as one. */
export function isGone(caught: unknown): boolean {
  return /\bHTTP (?:404|410)\b|https?:\/\/\S+ answered (?:404|410)\b/.test(wordsOf(caught));
}

/** A wait in words, for a refusal's reason: `2 minutes`, `6 hours`. */
export function waitWords(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes < 120) return `${minutes} minute${minutes === 1 ? "" : "s"}`;
  return `${Math.round(minutes / 60)} hours`;
}
