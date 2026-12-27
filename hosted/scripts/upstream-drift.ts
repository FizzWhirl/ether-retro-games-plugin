// Upstream drift: what the live upstream answers against what this code assumes (CONTRIBUTING.md,
// "Upstream drift").
//
//   node hosted/scripts/upstream-drift.ts [--only minerva,rroms,releases]
//
// Prints a Markdown report and exits 1 when anything differs, 0 when nothing does, and 2 when
// nothing does but some page could not be read. Its first line is the report's title, which
// `upstream-drift.yml` goes by. That runs it daily for r-Roms, and is sent a daily Minerva report from a
// home connection.
//
// - **Minerva.** Fixed pages, read with the plugin's own parsers (`providers/minerva.ts`,
//   `sources/minerva-page.ts`): a No-Intro and a Redump listing, an `Internet Archive/` mirror, a file
//   page and its JSON. Each page's shape (`listingShape`, `romPageShape`, `romJsonShape`) is compared
//   field by field with the same page saved under `test/fixtures/`, whose shape the tests pin. Live
//   only: the redirect a set path without its `/` gets, and the set's `.torrent` against the page.
//   Minerva once began lower-casing `data-file` and every Minerva play failed unnoticed; this names
//   such a field the day it changes.
// - **r-Roms.** Every page the indexer reads, through `extractPage`: still read, and still yielding
//   archive.org and Minerva sets in numbers near the ones measured, including the sets fetched above.
//   With a token they are read through GitHub's API: its raw host answers GitHub's own machines 429.
// - **Releases.** RomM (`ROMM_VERSION`, the version the plugin answers as), Argosy and Grout
//   (`compat/clients.json`) against their latest release. A newer one is drift, reported with the
//   lines of its API, schema and endpoint files that changed since the pin. compat.yml adopts it.
//
// Requests are spaced out (Minerva answers a quick second request 429). GitHub's API is asked with
// `GH_TOKEN` or `GITHUB_TOKEN` when set, else anonymously (60 requests an hour; a run uses 6).

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { DEFAULT_BASE, cleanSetPath, infoHashOf, listingUrl, originOf, parseListing, torrentAssetUrl } from "../src/providers/minerva.ts";
import { romPageDigests, romPageTorrent } from "../src/sources/minerva-page.ts";
import { torrentFiles } from "../src/sources/torrent.ts";
import { PAGES, extractPage, pageUrl, platformKeys, type RRomsSet } from "../src/sources/rroms.ts";
import { decodeEntities } from "../src/sources/reader.ts";

/** One page's or one check's facts, by field. Equal shapes are no drift. */
export type Shape = Record<string, string>;

const FIXTURES = new URL("../test/fixtures/", import.meta.url);
const REPO = new URL("../../", import.meta.url);
const ORIGIN = originOf(DEFAULT_BASE);

// ---------------------------------------------------------------------------------------------
// What is fetched
// ---------------------------------------------------------------------------------------------

/** The Minerva listings read, each with its saved copy. */
export const LISTINGS = [
  { name: "No-Intro listing", path: "No-Intro/Nintendo - Virtual Boy/", fixture: "upstream/minerva-no-intro-listing.html" },
  { name: "Redump listing", path: "Redump/Mattel - HyperScan/", fixture: "upstream/minerva-redump-listing.html" },
  {
    name: "Internet Archive mirror",
    path: "Internet Archive/teamgt19/nintendo-wii-u-usa-full-set-wua-format-embedded-dlc-updates/",
    fixture: "minerva-wiiu-wua-listing.html",
  },
] as const;

/** The file page read (a file of the No-Intro listing above), and its saved copies. */
export const ROM_ID = 2886065;
export const ROM_PAGE_FIXTURE = "upstream/minerva-rom-page.html";
export const ROM_JSON_FIXTURE = "upstream/minerva-rom.json";

/**
 * Sets the r-Roms index yielded when measured (2026-12-18), by kind. A count under 80% of its figure
 * is drift: rows the extraction no longer reads. Raise a figure when the megathread grows.
 */
export const RROMS_MEASURED: Readonly<Record<string, number>> = {
  "archive.org sets": 234,
  "Minerva No-Intro sets": 44,
  "Minerva Redump sets": 32,
  "Minerva Internet Archive mirrors": 75,
};

/** The upstream projects whose releases are pinned, and which of their changed lines are API. */
interface Upstream {
  name: string;
  repo: string;
  pin: () => string;
  prereleases: boolean;
  /** Files whose changes are reported. */
  files: RegExp;
  /** The changed lines reported: routes, fields, request annotations. */
  lines: RegExp;
}

function clients(): Record<string, { repo: string; tag?: string; prereleases?: boolean }> {
  return JSON.parse(readFileSync(new URL("compat/clients.json", REPO), "utf8")) as Record<string, { repo: string; tag?: string }>;
}

export const UPSTREAMS: readonly Upstream[] = [
  {
    name: "RomM",
    repo: "rommapp/romm",
    pin: () => /ROMM_VERSION = "([^"]+)"/.exec(readFileSync(new URL("hosted/src/romm/routes.ts", REPO), "utf8"))?.[1] ?? "",
    prereleases: false,
    // Routes, their parameters and the response models (`endpoints/responses/`).
    files: /^backend\/endpoints\//,
    lines: /^[+-](?:\s*@router\.\w+|\s*"\/[^"]*"|class \w+\(|\s{4}[a-z_][a-z0-9_]*\s*:\s*\S)/,
  },
  {
    name: "Argosy",
    repo: "rommapp/argosy-launcher",
    pin: () => clients().argosy?.tag ?? "",
    prereleases: true,
    // Its RomM client: Retrofit calls and Moshi fields.
    files: /^app\/src\/main\/kotlin\/com\/nendo\/argosy\/data\/remote\/romm\/[^/]+\.kt$/,
    lines: /^[+-].*@(?:GET|POST|PUT|PATCH|DELETE|HEAD|HTTP|Query|Path|Part|Field|Json)\b/,
  },
  {
    name: "Grout",
    repo: "rommapp/grout",
    pin: () => clients().grout?.tag ?? "",
    prereleases: false,
    // Its RomM client: endpoint paths and JSON fields.
    files: /^romm\/(?!.*_test\.go$)[^/]+\.go$/,
    lines: /^[+-].*(?:\bendpoint\w*\s*=|json:")/,
  },
];

// ---------------------------------------------------------------------------------------------
// Shapes: what the code depends on, read off one page
// ---------------------------------------------------------------------------------------------

function attributeNames(tag: string): string {
  return [...tag.matchAll(/(?:^|\s)([a-z-]+)=(?:"[^"]*"|'[^']*'|[^\s>]+)/gi)].map((match) => match[1]!.toLowerCase()).sort().join(",");
}

/** The distinct values, sorted, or `none`. */
function kinds(values: Iterable<string>): string {
  const set = [...new Set(values)].sort();
  return set.length === 0 ? "none" : set.join(" + ");
}

function share(count: number, total: number): string {
  return total === 0 ? "no entries" : count === total ? "every entry" : count === 0 ? "none" : "some entries";
}

/**
 * A listing's shape: whether `parseListing` reads its entries, where a name comes from and whether
 * its case survives, whether sizes and file page ids parse, where the magnet is, and the markup the
 * parser keys on.
 */
export function listingShape(html: string): Shape {
  const parsed = parseListing(html);
  const rows: Array<{ divAttributes: string; dataName: string | null; link: string; linkAttributes: string; size: string | null }> = [];
  for (const match of html.matchAll(/<div([^>]*class="file-row"[^>]*)>([\s\S]*?)<\/div>/gi)) {
    const anchor = /<a\s([^>]*href="\/rom\?id=\d+"[^>]*)>([\s\S]*?)<\/a>/i.exec(match[2] ?? "");
    if (anchor === null) continue;
    const dataName = /\bdata-file="([^"]*)"/i.exec(match[1] ?? "")?.[1];
    const size = /<span[^>]*>([\s\S]*?)<\/span>/i.exec(match[2] ?? "")?.[1];
    rows.push({
      divAttributes: attributeNames(match[1] ?? ""),
      dataName: dataName === undefined ? null : decodeEntities(dataName).trim(),
      link: decodeEntities((anchor[2] ?? "").replace(/<[^>]+>/g, "")).trim(),
      linkAttributes: attributeNames(anchor[1] ?? ""),
      size: size === undefined ? null : decodeEntities(size).trim(),
    });
  }
  const dataName = rows.map((row) => {
    if (row.dataName === null) return "absent";
    if (row.dataName === row.link) return row.link === row.link.toLowerCase() ? "" : "the link text";
    if (row.dataName === row.link.toLowerCase()) return "the link text lower-cased";
    return "other than the link text";
  });
  const linkText = rows.map((row) =>
    row.link === "" ? "empty" : row.dataName === null || row.dataName.toLowerCase() === row.link.toLowerCase() ? "the file name" : "other",
  );
  const named = parsed.files.map((file) => {
    const row = rows.find((candidate) => candidate.link.toLowerCase() === file.name.toLowerCase());
    if (row === undefined) return "not a link text";
    return file.name === row.link ? "the link text, case kept" : "the link text, case changed";
  });
  const spellings = rows.map((row) =>
    row.size === null ? "no size" : row.size.replace(/\d+(?:\.\d+)?/g, "N").replace(/\b[KMGTP]?i?B\b/, "<unit>"),
  );
  return {
    "entries parse": parsed.files.length > 0 ? "yes" : "no",
    "entry markup": kinds(rows.map((row) => `div ${row.divAttributes}; link ${row.linkAttributes}`)),
    "data-file": kinds(dataName.filter((kind) => kind !== "")),
    "link text": kinds(linkText),
    "parsed names": kinds(named),
    "size spelling": kinds(spellings),
    "sizes parse": share(parsed.files.filter((file) => file.size !== null).length, parsed.files.length),
    "file page ids": share(parsed.files.filter((file) => file.id !== undefined).length, parsed.files.length),
    magnet: parsed.magnet === null ? "not on the listing (read from a file page)" : "on the listing",
  };
}

function romData(html: string): Record<string, unknown> | null {
  const raw = /<script[^>]*\bid="rom-data"[^>]*>([\s\S]*?)<\/script>/i.exec(html)?.[1];
  if (raw === undefined) return null;
  try {
    const data: unknown = JSON.parse(raw);
    return typeof data === "object" && data !== null ? (data as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function fieldTypes(data: Record<string, unknown>, keys: readonly string[]): string {
  return keys.map((key) => `${key}: ${data[key] === null ? "null" : Array.isArray(data[key]) ? "array" : typeof data[key]}`).join(", ");
}

function magnetShape(magnet: string): string {
  const hash = infoHashOf(magnet);
  const dn = /[?&]dn=([^&]*)/.exec(magnet)?.[1];
  return `${/^[0-9A-F]{40}$/.test(hash) ? "btih of 40 hex" : `btih "${hash}"`}, dn ${dn === undefined ? "absent" : `"${decodeURIComponent(dn)}"`}`;
}

/** The `so=` of a magnet: the file's index in its torrent, which selects it. */
function soOf(magnet: string): number | null {
  const so = /[?&]so=(\d+)/.exec(magnet)?.[1];
  return so === undefined ? null : Number(so);
}

/**
 * A file page's shape: its `rom-data` JSON and the fields `romPageDigests` and `romPageTorrent` read,
 * where its torrent lives, its magnet, and the `so=` selector its magnet link carries.
 */
export function romPageShape(html: string): Shape {
  const data = romData(html);
  if (data === null) return { "rom-data": "absent or not JSON" };
  const digests = romPageDigests(html);
  const named = romPageTorrent(html);
  const link = /<a[^>]*\bid="magnet"[^>]*href="([^"]*)"/i.exec(html)?.[1];
  const so = link === undefined ? null : soOf(decodeEntities(link));
  return {
    "rom-data": "JSON",
    "rom-data fields": fieldTypes(data, ["id", "file_name", "full_path", "size", "sha1", "crc32", "so_id", "torrents", "magnet"]),
    digests:
      digests === null
        ? "not read"
        : `name, size, SHA-1${digests.crc32 === "" ? "" : ", CRC-32"}${digests.index === null ? "" : ", torrent index"}`,
    torrent: named === null ? "not read" : `${named.torrent.split("/")[0]}/<Minerva_Myrient - set>.torrent`,
    magnet: named === null ? "not read" : magnetShape(named.magnet),
    "magnet link so=": link === undefined ? "no magnet link" : so === null ? "absent" : so === digests?.index ? "the file's so_id" : `${so}, not the file's so_id`,
  };
}

/** `/rom?id=N&format=json`'s shape: its fields, and its magnet's torrent and `so=` against the page's. */
export function romJsonShape(json: string, page: string): Shape {
  let data: Record<string, unknown>;
  try {
    data = JSON.parse(json) as Record<string, unknown>;
  } catch {
    return { json: "not JSON" };
  }
  const magnet = typeof data.magnet === "string" ? data.magnet : "";
  const named = romPageTorrent(page);
  const digests = romPageDigests(page);
  const so = soOf(magnet);
  return {
    json: "JSON",
    fields: fieldTypes(data, ["id", "name", "fullPath", "size", "magnet"]),
    magnet: magnet === "" ? "absent" : magnetShape(magnet),
    torrent: named === null || magnet === "" ? "not compared" : infoHashOf(magnet) === infoHashOf(named.magnet) ? "the file page's" : "not the file page's",
    "so=": so === null ? "absent" : so === digests?.index ? "the file page's so_id" : `${so}, not the file page's so_id`,
    size: digests === null ? "not compared" : data.size === digests.size ? "the file page's" : "not the file page's",
  };
}

/**
 * How a page is marked up, without what it says: each distinct tag with its attributes, in order of
 * first use, and how often it occurs. Only classes, ids and the start of a link are kept as values, and
 * of the `rom-data` JSON only its fields. A parser can be mended from it without fetching the page.
 */
export function outline(html: string): string[] {
  const seen = new Map<string, number>();
  for (const match of html.matchAll(/<([a-z][a-z0-9]*)\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)) {
    const attributes = [...match[2]!.matchAll(/([a-z][a-z-]*)(?:=(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/gi)].map((attribute) => {
      const name = attribute[1]!.toLowerCase();
      const value = attribute[2] ?? attribute[3] ?? attribute[4] ?? "";
      if (["class", "id", "type", "draggable"].includes(name)) return `${name}="${value}"`;
      if (name === "href") return `href="${/^(?:magnet:|\/[a-z]*(?:\/|\?[a-z]+=)?|https?:)/i.exec(value)?.[0] ?? ""}…"`;
      return value === "" ? name : `${name}="…"`;
    });
    const tag = `<${[match[1]!.toLowerCase(), ...attributes].join(" ")}>`;
    seen.set(tag, (seen.get(tag) ?? 0) + 1);
  }
  const lines = [...seen].slice(0, 80).map(([tag, count]) => `${count} x ${tag}`.slice(0, 300));
  const data = romData(html);
  if (data !== null) lines.push(`rom-data: ${fieldTypes(data, Object.keys(data))}`);
  return lines;
}

function fixture(name: string): string {
  return readFileSync(new URL(name, FIXTURES), "utf8");
}

// ---------------------------------------------------------------------------------------------
// Fetching
// ---------------------------------------------------------------------------------------------

const PAUSE_MS = 1_500;
let lastMinerva = 0;

async function pause(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

/** One request, spaced from the last one to Minerva, a 429 waited out. */
async function get(url: string, init: RequestInit = {}): Promise<Response> {
  const minerva = url.startsWith(ORIGIN);
  for (let attempt = 0; ; attempt += 1) {
    if (minerva) {
      await pause(Math.max(0, lastMinerva + PAUSE_MS - Date.now()));
      lastMinerva = Date.now();
    }
    const response = await fetch(url, { ...init, signal: AbortSignal.timeout(60_000) });
    if (response.status !== 429 || attempt >= 3) return response;
    await pause(Math.min(Number(response.headers.get("retry-after")) || 2, 10) * 1000);
  }
}

async function text(url: string): Promise<string> {
  const response = await get(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.text();
}

function github(path: string): Promise<unknown> {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const headers: Record<string, string> = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  if (token) headers.Authorization = `Bearer ${token}`;
  return get(`https://api.github.com/${path}`, { headers }).then(async (response) => {
    if (!response.ok) throw new Error(`GitHub ${path} answered ${response.status}`);
    return response.json();
  });
}

// ---------------------------------------------------------------------------------------------
// The checks
// ---------------------------------------------------------------------------------------------

/** One compared thing: what was expected, what was found. */
interface Check {
  section: string;
  name: string;
  expected: Shape;
  live: Shape;
  /** Why the live side could not be read, which says nothing about whether it changed. */
  unread?: string;
  /** The live page's markup (`outline`), reported when it differs. */
  tags?: string[];
}

/** Fields whose values differ, or that one side lacks. */
export function differences(expected: Shape, live: Shape): Array<{ field: string; expected: string; live: string }> {
  const fields = [...new Set([...Object.keys(expected), ...Object.keys(live)])];
  return fields
    .filter((field) => expected[field] !== live[field])
    .map((field) => ({ field, expected: expected[field] ?? "(absent)", live: live[field] ?? "(absent)" }));
}

/**
 * A line naming which fields differ, whatever they now read as: the same drift gives the same line on
 * another day, so Claude Code looks at it once (upstream-drift.yml).
 */
export function driftMark(checks: ReadonlyArray<Pick<Check, "section" | "name" | "expected" | "live">>): string {
  const fields = checks.flatMap((check) => differences(check.expected, check.live).map((diff) => `${check.section}/${check.name}/${diff.field}`));
  return `<!-- drift ${createHash("sha256").update(fields.sort().join("\n")).digest("hex").slice(0, 16)} -->`;
}

async function minerva(): Promise<Check[]> {
  const checks: Check[] = [];
  const section = "Minerva";
  const failed = (name: string, expected: Shape, error: unknown): Check => {
    const message = error instanceof Error ? error.message : String(error);
    return / answered 404$/.test(message)
      ? { section, name, expected: { page: "there" }, live: { page: "gone" } }
      : { section, name, expected, live: expected, unread: message };
  };

  for (const listing of LISTINGS) {
    const expected = listingShape(fixture(listing.fixture));
    try {
      const page = await text(listingUrl(DEFAULT_BASE, listing.path));
      checks.push({ section, name: listing.name, expected, live: listingShape(page), tags: outline(page) });
    } catch (error) {
      checks.push(failed(listing.name, expected, error));
    }
  }

  // A set path without its `/` is answered with a redirect page that parses as an empty listing:
  // `cleanSetPath` adds it. Should the host start serving the listing there, or redirect elsewhere,
  // that rule is worth reading again.
  const slashed = listingUrl(DEFAULT_BASE, cleanSetPath(LISTINGS[0].path)!);
  const bare = slashed.replace(/\/$/, "");
  const redirect = { "without its '/'": "a redirect to the path with it, whose page lists nothing" };
  try {
    const response = await get(bare, { redirect: "manual" });
    const location = response.headers.get("location") ?? "";
    const target = location === "" ? "" : new URL(location, bare).href;
    const lists = parseListing(await response.text()).files.length > 0;
    checks.push({
      section,
      name: "set path",
      expected: redirect,
      live: {
        "without its '/'":
          response.status >= 300 && response.status < 400 && target === slashed && !lists
            ? redirect["without its '/'"]
            : `${response.status}${location === "" ? "" : ` to ${location}`}${lists ? ", listing files" : ""}`,
      },
    });
  } catch (error) {
    checks.push(failed("set path", redirect, error));
  }

  const pageFixture = fixture(ROM_PAGE_FIXTURE);
  let page: string | null = null;
  try {
    page = await text(`${ORIGIN}/rom?id=${ROM_ID}`);
    checks.push({ section, name: "file page", expected: romPageShape(pageFixture), live: romPageShape(page), tags: outline(page) });
  } catch (error) {
    checks.push(failed("file page", romPageShape(pageFixture), error));
  }
  const jsonExpected = romJsonShape(fixture(ROM_JSON_FIXTURE), pageFixture);
  try {
    if (page === null) throw new Error("its file page was not read");
    checks.push({ section, name: "file JSON", expected: jsonExpected, live: romJsonShape(await text(`${ORIGIN}/rom?id=${ROM_ID}&format=json`), page) });
  } catch (error) {
    checks.push(failed("file JSON", jsonExpected, error));
  }

  // The set's torrent, where the file page says it is: it must list the page's file at the page's size,
  // and the listing's rounded sizes must be near the torrent's exact ones.
  const torrentExpected = { "the page's file": "listed at the page's size", "listing sizes": "within 1% of the torrent's" };
  try {
    const named = page === null ? null : romPageTorrent(page);
    const digests = page === null ? null : romPageDigests(page);
    if (named === null || digests === null) throw new Error(page === null ? "its file page was not read" : "the file page names no torrent");
    const response = await get(torrentAssetUrl(ORIGIN, named.torrent));
    if (!response.ok) throw new Error(`the torrent answered ${response.status}`);
    const files = torrentFiles(new Uint8Array(await response.arrayBuffer()));
    const lengthOf = (name: string): number | undefined => files.find((file) => file.path[file.path.length - 1] === name)?.length;
    const listed = parseListing(await text(listingUrl(DEFAULT_BASE, LISTINGS[0].path))).files;
    const near = listed.filter((file) => {
      const length = lengthOf(file.name);
      return file.size !== null && length !== undefined && Math.abs(file.size - length) <= length * 0.01 + 1024;
    });
    checks.push({
      section,
      name: "set torrent",
      expected: torrentExpected,
      live: {
        "the page's file": lengthOf(digests.name) === digests.size ? "listed at the page's size" : `listed at ${lengthOf(digests.name) ?? "no size"}, the page says ${digests.size}`,
        "listing sizes": near.length === listed.length && listed.length > 0 ? "within 1% of the torrent's" : `${near.length} of ${listed.length} within 1% of the torrent's`,
      },
    });
  } catch (error) {
    checks.push(failed("set torrent", torrentExpected, error));
  }
  return checks;
}

/** A page's source, or why there is none: `gone` when the megathread no longer has it. */
async function rromsPage(page: string): Promise<{ source: string } | { missing: "gone" | "unread" }> {
  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  const [, owner, repo, branch, ...path] = new URL(pageUrl(page)).pathname.split("/");
  try {
    const response = token
      ? await get(`https://api.github.com/repos/${owner}/${repo}/contents/${path.join("/")}?ref=${branch}`, {
          headers: { Accept: "application/vnd.github.raw+json", Authorization: `Bearer ${token}`, "X-GitHub-Api-Version": "2022-11-28" },
        })
      : await get(pageUrl(page));
    if (response.ok) return { source: await response.text() };
    return { missing: response.status === 404 ? "gone" : "unread" };
  } catch {
    return { missing: "unread" };
  }
}

async function rroms(): Promise<{ checks: Check[]; counts: Record<string, number> }> {
  const section = "r-Roms";
  const keys = platformKeys();
  const seen = new Set<string>();
  const sets: RRomsSet[] = [];
  const gone: string[] = [];
  const unread: string[] = [];
  for (const page of PAGES) {
    const read = await rromsPage(page);
    if ("source" in read) sets.push(...extractPage(page, read.source, keys, seen));
    else (read.missing === "gone" ? gone : unread).push(page);
  }
  const minervaIds = sets.filter((set) => set.host === "minerva").map((set) => set.id);
  const counts: Record<string, number> = {
    "archive.org sets": new Set(sets.filter((set) => set.host === "archive_org").map((set) => set.id)).size,
    "Minerva No-Intro sets": new Set(minervaIds.filter((id) => id.startsWith("No-Intro/"))).size,
    "Minerva Redump sets": new Set(minervaIds.filter((id) => id.startsWith("Redump/"))).size,
    "Minerva Internet Archive mirrors": new Set(minervaIds.filter((id) => id.startsWith("Internet Archive/"))).size,
  };
  const expected: Shape = { pages: "all there" };
  const live: Shape = { pages: gone.length === 0 ? "all there" : `gone: ${gone.join(", ")}` };
  // Counts without some pages say nothing about the megathread.
  if (unread.length > 0) return { checks: [{ section, name: "megathread", expected, live, unread: `no set was counted without ${unread.join(", ")}` }], counts: {} };
  for (const [kind, measured] of Object.entries(RROMS_MEASURED)) {
    expected[kind] = `at least ${Math.ceil(measured * 0.8)}`;
    live[kind] = (counts[kind] ?? 0) >= Math.ceil(measured * 0.8) && (counts[kind] ?? 0) > 0 ? expected[kind]! : `${counts[kind] ?? 0}`;
  }
  // The sets the Minerva checks fetch are the ones the megathread links (HyperScan's is not linked).
  for (const listing of [LISTINGS[0], LISTINGS[2]]) {
    expected[`links ${listing.path}`] = "yes";
    live[`links ${listing.path}`] = minervaIds.includes(listing.path) ? "yes" : "no";
  }
  return { checks: [{ section, name: "megathread", expected, live }], counts };
}

interface Release {
  name: string;
  repo: string;
  pin: string;
  latest: string;
  published: string;
  report: string[];
}

async function releases(): Promise<{ checks: Check[]; found: Release[] }> {
  const checks: Check[] = [];
  const found: Release[] = [];
  for (const upstream of UPSTREAMS) {
    const pin = upstream.pin();
    try {
      const release = (
        upstream.prereleases
          ? ((await github(`repos/${upstream.repo}/releases?per_page=1`)) as Array<{ tag_name: string; published_at: string }>)[0]
          : ((await github(`repos/${upstream.repo}/releases/latest`)) as { tag_name: string; published_at: string })
      )!;
      checks.push({ section: "Releases", name: upstream.name, expected: { release: pin }, live: { release: release.tag_name } });
      if (release.tag_name === pin) continue;
      found.push({ name: upstream.name, repo: upstream.repo, pin, latest: release.tag_name, published: release.published_at.slice(0, 10), report: await apiChanges(upstream, pin, release.tag_name) });
    } catch (error) {
      checks.push({ section: "Releases", name: upstream.name, expected: { release: pin }, live: { release: pin }, unread: error instanceof Error ? error.message : String(error) });
    }
  }
  return { checks, found };
}

/** The changed lines of an upstream's API files between two tags, at most 80. */
async function apiChanges(upstream: Upstream, from: string, to: string): Promise<string[]> {
  const compare = (await github(`repos/${upstream.repo}/compare/${encodeURIComponent(from)}...${encodeURIComponent(to)}?per_page=1`)) as {
    total_commits: number;
    files?: Array<{ filename: string; status: string; patch?: string }>;
  };
  const files = (compare.files ?? []).filter((file) => upstream.files.test(file.filename));
  const out = [`${compare.total_commits} commits; ${(compare.files ?? []).length} files changed${(compare.files ?? []).length >= 300 ? " (GitHub lists 300 at most)" : ""}, ${files.length} of them API files.`];
  const lines: string[] = [];
  for (const file of files) {
    if (file.patch === undefined) {
      lines.push(`${file.filename} (${file.status}; too large for GitHub to show)`);
      continue;
    }
    const changed = apiLines(file.patch, upstream.lines);
    if (changed.length > 0 || file.status !== "modified") lines.push(`${file.filename} (${file.status})`, ...changed.map((line) => `    ${line}`));
  }
  if (lines.length > LINES_REPORTED) out.push(...lines.slice(0, LINES_REPORTED), `… ${lines.length - LINES_REPORTED} more lines`);
  else out.push(...lines);
  return out;
}

const LINES_REPORTED = 150;

/**
 * A patch's API lines, `+ …` or `- …`: a route decorator and a route path on its own line both read
 * as `route "<path>"`, a line removed and added again unchanged (a reformat) is left out, and so is
 * the `request: Request` every route takes.
 */
export function apiLines(patch: string, wanted: RegExp): string[] {
  const read: Array<{ sign: string; token: string }> = [];
  for (const line of patch.split("\n")) {
    if (!wanted.test(line) || /^(\+\+\+|---)/.test(line)) continue;
    const sign = line[0]!;
    const body = line.slice(1).trim().replace(/,$/, "");
    const route = /^@router\.(\w+)\(\s*"([^"]*)"/.exec(body) ?? /^()"(\/[^"]*)"$/.exec(body);
    if (/^@router\.\w+\($/.test(body) || body === "request: Request") continue;
    read.push({ sign, token: route === null ? body : `route "${route[2]}"` });
  }
  const added = new Set(read.filter((line) => line.sign === "+").map((line) => line.token));
  const removed = new Set(read.filter((line) => line.sign === "-").map((line) => line.token));
  const kept = read.filter((line) => !(added.has(line.token) && removed.has(line.token)));
  return [...new Set(kept.map((line) => `${line.sign} ${line.token}`))];
}

// ---------------------------------------------------------------------------------------------
// Report
// ---------------------------------------------------------------------------------------------

async function main(): Promise<number> {
  const only = (() => {
    const at = process.argv.indexOf("--only");
    return at === -1 ? null : new Set((process.argv[at + 1] ?? "").split(","));
  })();
  const wanted = (section: string): boolean => only === null || only.has(section);

  const checks: Check[] = [];
  let counts: Record<string, number> = {};
  let found: Release[] = [];
  if (wanted("minerva")) checks.push(...(await minerva()));
  if (wanted("rroms")) {
    const read = await rroms();
    checks.push(...read.checks);
    counts = read.counts;
  }
  if (wanted("releases")) {
    const read = await releases();
    checks.push(...read.checks);
    found = read.found;
  }

  const drifted = checks.filter((check) => differences(check.expected, check.live).length > 0);
  const sections = [...new Set(drifted.map((check) => (check.section === "Releases" ? check.name : check.section)))];
  const unread = checks.filter((check) => check.unread !== undefined);
  const out: string[] = [];
  out.push(
    sections.length > 0
      ? `# Upstream drift: ${sections.join(", ")}`
      : unread.length > 0
        ? `# Not read: ${[...new Set(unread.map((check) => check.section))].join(", ")}`
        : "# No upstream drift",
    "",
  );
  out.push("From `hosted/scripts/upstream-drift.ts` (CONTRIBUTING.md, \"Upstream drift\").", "");
  if (drifted.length > 0) {
    out.push("## What differs", "", "| Upstream | Page or check | Field | Expected | Live |", "| --- | --- | --- | --- | --- |");
    for (const check of drifted) {
      for (const diff of differences(check.expected, check.live)) {
        out.push(`| ${check.section} | ${check.name} | ${diff.field} | ${diff.expected.replace(/\|/g, "\\|")} | ${diff.live.replace(/\|/g, "\\|")} |`);
      }
    }
    out.push("");
    for (const check of drifted) {
      if (check.tags !== undefined) out.push(`### The tags of the live ${check.name}`, "", "```", ...check.tags.map((line) => line.replace(/`/g, "'")), "```", "");
    }
  }
  for (const release of found) {
    out.push(
      `## ${release.name} ${release.latest} (published ${release.published}), pinned ${release.pin}`,
      "",
      `https://github.com/${release.repo}/compare/${release.pin}...${release.latest}`,
      "",
      "```diff",
      ...release.report,
      "```",
      "",
    );
  }
  out.push("## Checked", "");
  for (const check of checks) {
    const state = differences(check.expected, check.live).length > 0 ? "**differs**" : check.unread !== undefined ? "**not read**" : "same";
    out.push(`- ${state}: ${check.section}, ${check.name}${check.unread === undefined ? "" : ` (${check.unread})`}`);
  }
  if (Object.keys(counts).length > 0) out.push("", `r-Roms yields ${Object.entries(counts).map(([kind, count]) => `${count} ${kind}`).join(", ")}.`);
  if (drifted.length > 0) out.push("", driftMark(drifted));
  console.log(out.join("\n"));
  return drifted.length > 0 ? 1 : unread.length > 0 ? 2 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.log(`# Upstream drift: the check failed\n\n${error instanceof Error ? error.stack ?? error.message : String(error)}`);
      process.exit(1);
    },
  );
}
