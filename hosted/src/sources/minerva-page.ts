// Reading one Minerva file page (`/rom?id=<n>`), which names its set's torrent and magnet, and
// waiting out the 429 Minerva answers a quick second request with. Shared by the Minerva provider
// and the extras index, which sits below it.

import { spinWait, type Host } from "../host.ts";

/** How often a 429 from Minerva's host is waited out and asked again, and the longest one wait. */
export const RATE_LIMIT_RETRIES = 2;
export const RATE_LIMIT_WAIT_MS = 2_000;

/** A 429's `Retry-After` in ms, at most {@link RATE_LIMIT_WAIT_MS}. */
export function retryAfterMs(headers: Record<string, string> | undefined): number {
  const raw = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === "retry-after")?.[1];
  const seconds = Number(raw);
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, RATE_LIMIT_WAIT_MS) : RATE_LIMIT_WAIT_MS;
}

/** The set torrent a Minerva file page names (`/rom?id=N`, its `rom-data` JSON), or null. */
export function romPageTorrent(page: string): { torrent: string; magnet: string } | null {
  const data = /<script[^>]*\bid="rom-data"[^>]*>([\s\S]*?)<\/script>/i.exec(page);
  if (data === null) return null;
  try {
    const rom = JSON.parse(data[1] ?? "") as { torrents?: unknown; magnet?: unknown };
    if (typeof rom.torrents !== "string" || rom.torrents.trim() === "" || typeof rom.magnet !== "string") return null;
    return { torrent: rom.torrents.trim(), magnet: rom.magnet };
  } catch {
    return null;
  }
}

/** What a Minerva file page says of its own file: Minerva's figures for the bytes its torrent holds. */
export interface FileDigests {
  /** The file's name, as the torrent spells it. */
  name: string;
  /** Its exact length. */
  size: number;
  /** Lower-case hex. */
  sha1: string;
  crc32: string;
  /** The file's index in its torrent (`so=` in the page's own magnet), or null. */
  index: number | null;
}

/**
 * The file's own size and digests a Minerva file page's `rom-data` names, or null.
 *
 * Measured 2026-12-18 on a Wii U `.wua`: `file_name`, `size` (8,904,856,076, the
 * torrent's length to the byte), `md5`, `sha1`, `sha256`, `crc32` and `so_id` (1841, the file's index
 * in the uploader's torrent). They are the digests of the file Minerva holds, **not of a member inside
 * it**: a cartridge's `.zip` names the zip's SHA-1, not the ROM's. No listing or JSON
 * endpoint names them in bulk (`/rom?id=N&format=json` gives the size and magnet only), so a page is
 * read per file, and only for the file a play is about to serve.
 */
export function romPageDigests(page: string): FileDigests | null {
  const data = /<script[^>]*\bid="rom-data"[^>]*>([\s\S]*?)<\/script>/i.exec(page);
  if (data === null) return null;
  try {
    const rom = JSON.parse(data[1] ?? "") as { file_name?: unknown; size?: unknown; sha1?: unknown; crc32?: unknown; so_id?: unknown };
    const sha1 = typeof rom.sha1 === "string" ? rom.sha1.trim().toLowerCase() : "";
    const crc32 = typeof rom.crc32 === "string" ? rom.crc32.trim().toLowerCase() : "";
    if (typeof rom.file_name !== "string" || typeof rom.size !== "number" || !Number.isSafeInteger(rom.size) || rom.size <= 0) return null;
    if (!/^[0-9a-f]{40}$/.test(sha1)) return null;
    return {
      name: rom.file_name,
      size: rom.size,
      sha1,
      crc32: /^[0-9a-f]{8}$/.test(crc32) ? crc32 : "",
      index: typeof rom.so_id === "number" && Number.isSafeInteger(rom.so_id) ? rom.so_id : null,
    };
  } catch {
    return null;
  }
}

/** One Minerva file page, waiting out a 429 as {@link readFilePage} does. Throws on any other failure. */
async function filePage(host: Host, origin: string, romId: number, timeoutMs?: number): Promise<string> {
  const pageUrl = `${origin}/rom?id=${romId}`;
  const request = { method: "GET" as const, url: pageUrl, headers: { Accept: "text/html" }, ...(timeoutMs === undefined ? {} : { timeoutMs }) };
  let page = await host.http.fetch(request);
  for (let attempt = 0; page.status === 429 && attempt < RATE_LIMIT_RETRIES; attempt += 1) {
    spinWait(retryAfterMs(page.headers));
    page = await host.http.fetch(request);
  }
  if (page.status >= 400) throw new Error(`${pageUrl} answered ${page.status}`);
  return page.body;
}

/** The file's own size and SHA-1 from its page (`romPageDigests`). Throws when the page names none. */
export async function readFileDigests(host: Host, origin: string, romId: number, timeoutMs?: number): Promise<FileDigests> {
  const digests = romPageDigests(await filePage(host, origin, romId, timeoutMs));
  if (digests === null) throw new Error(`${origin}/rom?id=${romId} names no size and SHA-1`);
  return digests;
}

/**
 * The set's magnet and torrent from one file page (`/rom?id=<n>`), waiting out Minerva's 429.
 *
 * **Since 2026-12-13 a listing no longer carries the set's magnet**: its buttons fetch it from
 * `/rom?id=<n>&format=json` when pressed. The file page's `rom-data` still names the set's torrent
 * and its magnet (measured on the Virtual Boy set), so that is where the magnet is read.
 */
export async function readFilePage(host: Host, origin: string, romId: number): Promise<{ torrent: string; magnet: string }> {
  const pageUrl = `${origin}/rom?id=${romId}`;
  // **Minerva answers a quick second request 429 with `Retry-After: 1`** (measured 2026-12-01: the
  // file page right after the set's listing), so a 429 is waited out, briefly, and asked again.
  let page = await host.http.fetch({ method: "GET", url: pageUrl, headers: { Accept: "text/html" } });
  for (let attempt = 0; page.status === 429 && attempt < RATE_LIMIT_RETRIES; attempt += 1) {
    spinWait(retryAfterMs(page.headers));
    page = await host.http.fetch({ method: "GET", url: pageUrl, headers: { Accept: "text/html" } });
  }
  if (page.status >= 400) throw new Error(`${pageUrl} answered ${page.status}`);
  const named = romPageTorrent(page.body);
  if (named === null) throw new Error(`${pageUrl} names no torrent`);
  return named;
}
