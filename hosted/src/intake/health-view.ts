// The owner page's rows (`page.ts`), from the census (`health-census.ts`), the failure log
// (`sources/health-log.ts`) and the settings, in words an owner can act on.
//
// Nothing here asks the network or a blob: the page has two seconds (`budget.ts`).

import type { Host, KvService } from "../host.ts";
import { grouped } from "../numbers.ts";
import { PLUGIN_ID } from "../library.ts";
import type { Phase, Rows } from "../page.ts";
// @full-only
import { minervaOn } from "../settings.ts";
// @end-full
import { readFailures, type FailureGroup } from "../sources/health-log.ts";
import { labelOf } from "../sources/platform-label.ts";
import { accessOf, readCensus, type PlatformCensus } from "./health-census.ts";

/** "5 min", "3 h", "2 d": how long ago, or how long until, for a person. */
export function span(ms: number): string {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.round(hours / 24)} d`;
}

export function plural(n: number, singular: string): string {
  return `${grouped(n)} ${singular}${n === 1 ? "" : "s"}`;
}

/** 66 for 1,719 of 2,578; never 100 while one is missing, nor 0 while there is one. */
function percent(part: number, whole: number): number {
  return part > 0 && whole > 0 ? Math.max(1, Math.floor((part / whole) * 100)) : 0;
}

/** The place a census source is in: a TOSEC set and the DOS collection are on the Internet Archive too. */
const PLACES: Partial<Record<string, string>> = {
  // @full-only
  "archive.org": "Internet Archive",
  TOSEC: "Internet Archive",
  TDC: "Internet Archive",
  Minerva: "Minerva",
  NoPayStation: "NoPayStation",
  // @end-full
  "TIC-80": "TIC-80 website",
};

/** Games per place. A game counts for one Internet Archive set at most, so those add up; one Minerva holds too counts for both. */
function byPlace(entry: PlatformCensus, into: Record<string, number> = {}): Record<string, number> {
  for (const [source, games] of Object.entries(entry.by)) {
    // A source plugin gives its sources' names as they are read.
    const place = PLACES[source] ?? source;
    if (games > 0) into[place] = (into[place] ?? 0) + games;
  }
  return into;
}

/** What the census says of every kept platform together. */
export interface CensusTotals {
  counted: number;
  /** Kept platforms not counted yet. */
  waiting: number;
  listed: number;
  copies: number;
  /** Games only an Internet Archive account is missing for (`health-census.ts`). */
  login: number;
  /** Games only a debrid service is missing for. */
  debrid: number;
  /** Games either or both of them would add. */
  locked: number;
  /** Games with no copy found at all. */
  missing: number;
  percent: number;
  /** Games per place. */
  by: Record<string, number>;
  /** Platforms counted before a debrid service was added, so without what Minerva holds. */
  beforeDebrid: number;
}

export function censusTotals(census: Record<string, PlatformCensus>, kept: readonly string[]): CensusTotals {
  const done = kept.map((slug) => census[slug]).filter((entry) => entry !== undefined);
  const sum = (of: (entry: PlatformCensus) => number): number => done.reduce((total, entry) => total + of(entry), 0);
  const listed = sum((entry) => entry.listed);
  const copies = sum((entry) => entry.playable);
  const by: Record<string, number> = {};
  for (const entry of done) byPlace(entry, by);
  return {
    counted: done.length,
    waiting: kept.length - done.length,
    listed,
    copies,
    login: sum((entry) => entry.login),
    debrid: sum((entry) => entry.debrid),
    locked: sum((entry) => entry.locked),
    missing: sum(missingOf),
    percent: percent(copies, listed),
    by,
    // @full-only
    beforeDebrid: done.filter((entry) => !entry.hasDebrid && entry.minerva !== null).length,
    // @end-full
    // @marketplace beforeDebrid: 0,
  };
}

/** Games with no copy found, not even one behind an account or a debrid service. */
function missingOf(entry: PlatformCensus): number {
  return entry.listed - entry.playable - entry.locked;
}

/** The columns the Platforms tab sorts by. */
const SORTS = ["platform", "listed", "copies", "missing"] as const;

/** The Platforms tab: rows for the platforms whose name holds `q`, in the order asked for. */
export function platformRows(
  census: Record<string, PlatformCensus>,
  kept: readonly string[],
  /** Games each platform lists on devices, known before it is counted. */
  published: Record<string, number>,
  ask: { q?: string; sort?: string; dir?: string },
  indexers: number | null,
): { rows: Rows; sort: string; dir: string; note: string } {
  const sort = SORTS.find((key) => key === ask.sort) ?? "platform";
  const dir = ask.dir === "desc" ? "desc" : "asc";
  const q = (ask.q ?? "").trim().toLowerCase();
  const value = (slug: string): number => {
    const entry = census[slug];
    if (sort === "listed") return entry?.listed ?? published[slug] ?? -1;
    if (entry === undefined) return -1;
    return sort === "missing" ? missingOf(entry) : entry.playable / Math.max(1, entry.listed);
  };
  const byName = (a: string, b: string): number => labelOf(a).localeCompare(labelOf(b));
  const slugs = kept
    .filter((slug) => q === "" || labelOf(slug).toLowerCase().includes(q) || slug.includes(q))
    .sort((a, b) => {
      const order = sort === "platform" ? byName(a, b) : value(a) - value(b);
      return (dir === "desc" ? -order : order) || byName(a, b);
    });
  const rows = slugs.map((slug) => {
    const entry = census[slug];
    const row = { id: slug, platform: labelOf(slug), listed: "", copies: "", share: "", tone: "muted", needs: "", missing: "" };
    if (entry === undefined) return { ...row, listed: published[slug] === undefined ? "" : grouped(published[slug]), copies: "Checking" };
    if (entry.listed === 0) return { ...row, listed: "None listed" };
    const share = percent(entry.playable, entry.listed);
    return {
      ...row,
      listed: grouped(entry.listed),
      copies: grouped(entry.playable),
      share: `(${share}%)`,
      tone: share < 50 ? "warning" : "default",
      needs: grouped(entry.locked),
      missing: grouped(missingOf(entry)),
    };
  });
  const totals = censusTotals(census, kept);
  // @full-only
  // Said only while it matters: a count made from half an index is low.
  const partial = kept.filter((slug) => census[slug]?.setIndex?.partial === true).length;
  // @end-full
  const note = ["Ready to download means a copy was found in your sources."];
  if (indexers !== null) note.push(indexers > 0 ? "For the rest, your indexers are searched when you download." : "Add an indexer to look for the rest.");
  note.push(totals.waiting > 0 ? `${plural(totals.waiting, "platform")} still to check.` : "Checked daily.");
  // @full-only
  if (partial > 0) note.push(`${plural(partial, "platform")} may gain more: the Internet Archive's file lists are still being read.`);
  // @end-full
  return { rows, sort, dir, note: note.join(" ") };
}

/** What a failure means and what to do about it, for the owner. */
export function problemWords(group: Pick<FailureGroup, "source" | "reason">, indexers: number | null = null): { what: string; next: string } {
  const retry = "Download it again to retry";
  const alone = "Nothing, it retries by itself";
  switch (`${group.source}|${group.reason}`) {
    case "every source|no playable source":
      return { what: "No source had a copy of the game", next: indexers === 0 ? "Download it again later, or add an indexer" : "Download it again later" };
    case "zipped set|disc incomplete":
      return { what: "Part of the game was in no source", next: retry };
    case "zipped set|failed-prepare mark":
      return { what: "The game could not be prepared", next: retry };
    case "trusted set archive|archive refused":
      return { what: "A copy could not be opened", next: "Download it again to use another copy" };
    // @full-only
    case "archive.org stream|stream failed to open":
      return { what: "The Internet Archive did not start the download", next: retry };
    // @end-full
    case "the debrid|offer failed to open":
      return { what: "The debrid service did not start the download", next: retry };
    // @full-only
    case "archive.org sets|header check refused":
      return { what: "A copy was not the file it claimed to be", next: "Nothing, that copy is skipped from now on" };
    case "set index|build failed":
      return { what: "The Internet Archive's file lists could not be read in full", next: alone };
    case "set index|building over 15 minutes":
      return { what: "The Internet Archive's file lists are slow to read", next: "Nothing, it carries on by itself" };
    case "Minerva index|not built":
      return { what: "Minerva's file list could not be read", next: alone };
    // @end-full
  }
  // @full-only
  const source = group.source === "archive.org" ? "The Internet Archive" : group.source;
  // @end-full
  // @marketplace const source = group.source;
  const status = /^HTTP (\d+)$/.exec(group.reason)?.[1];
  if (status !== undefined) return { what: `${source} answered with an error (${status})`, next: retry };
  return { what: `${source}: ${group.reason}`, next: retry };
}

/** The sources whose failures are about a list of files, so no game is named and nobody need do anything. */
// @full-only
const LISTS = new Set(["set index", "Minerva index"]);
// @end-full
// @marketplace const LISTS = new Set<string>();
/** Those whose hold is on the game itself. Every other hold is on one source, and a retry may use another. */
const HOLDS_GAME = new Set(["every source", "zipped set"]);

/** The Recent problems tab, the most recent first. */
export function problemRows(failures: readonly FailureGroup[], now: number, indexers: number | null): { rows: Rows; note: string } {
  const rows = failures.map((group) => {
    const { what, next } = problemWords(group, indexers);
    const held = HOLDS_GAME.has(group.source) && group.until !== null && group.until > now;
    return {
      id: `${group.platform}:${group.source}:${group.reason}`,
      game: LISTS.has(group.source) ? "" : group.sample,
      platform: group.platform === "" ? "" : labelOf(group.platform),
      what,
      last: `${span(now - group.last)} ago${group.count > 1 ? `, ${grouped(group.count)} times` : ""}`,
      next: held ? next.replace(/^Download it again(?: later| to retry)?/, `Download it again after ${span(group.until! - now)}`) : next,
    };
  });
  return { rows, note: "Failed downloads and checks from the last two weeks, newest first." };
}

/** One of Ether's indexers, as `sources.resolve` kind `indexers` names it. */
export interface ListedIndexer {
  indexerId?: string;
  indexer?: string;
}

/** Ether's id for Retro Games Sources among its indexers (ADR-0128); other source plugins are for films and shows. */
const SOURCES_PLUGIN = `plugin:${PLUGIN_ID}-sources`;

/** The owner's own indexers, and whether Retro Games Sources is installed and on: Ether lists every source plugin among them. */
export function sortIndexers(listed: readonly ListedIndexer[]): { own: ListedIndexer[]; sourcePlugin: boolean } {
  return { own: listed.filter((each) => !each.indexerId?.startsWith("plugin:")), sourcePlugin: listed.some((each) => each.indexerId === SOURCES_PLUGIN) };
}

/** What Ether itself has set up for finding copies; null when it would not say. */
export interface EtherSources {
  /** The owner's own; Ether lists source plugins among them. */
  indexers: number;
  /** Retro Games Sources is installed and on, which only the Marketplace version asks. */
  sourcePlugin?: boolean;
  debrid: boolean;
}

/** Ether's indexers and debrid service: local reads (`guided-setup.ts`, `sourcesStep`). */
export async function etherSources(host: Host): Promise<EtherSources | null> {
  try {
    const listed = (await host.sources?.resolve({ kind: "indexers" })) as { indexers?: ListedIndexer[] } | undefined;
    if (listed === undefined) return null;
    const { own, sourcePlugin } = sortIndexers(listed.indexers ?? []);
    return { indexers: own.length, sourcePlugin, debrid: (await accessOf(host)).debrid };
  } catch {
    return null;
  }
}

/** What the Overview tab is told of the install. */
export interface Install {
  /** Source keys turned on in the settings. */
  enabled: readonly string[];
  /** Null when Ether would not say. */
  ether: EtherSources | null;
  /** An Internet Archive account is saved. */
  account: boolean;
  /** The Internet Archive refused that account. */
  refused: boolean;
  /** A device has signed in. */
  device: boolean;
}

/** The sources with a switch in the settings that hold games: the r-Roms list only names sets for the first two. */
const SWITCHES: ReadonlyArray<{ key: string; source: string }> = [
  // @full-only
  { key: "archive_org", source: "Internet Archive" },
  { key: "minerva", source: "Minerva" },
  { key: "nopaystation", source: "NoPayStation" },
  // @end-full
  { key: "tic80", source: "TIC-80 website" },
];

/**
 * The Overview's sources: the plugin's own, then Ether's. `variant` colours the status badge. An `idle`
 * one (`idleSources`) is not shown: "On" with 0 games read as a fault.
 */
export function sourceRows(install: Install, totals: CensusTotals, idle: ReadonlySet<string> = new Set()): Rows {
  const rows: Rows = SWITCHES.filter(({ key }) => !idle.has(key)).map(({ key, source }) => {
    if (!install.enabled.includes(key)) return { id: key, source, state: "Off", variant: "outline", games: "" };
    // @full-only
    if (key === "minerva" && !minervaOn(install.enabled)) return { id: key, source, state: "Needs the r-Roms megathread", variant: "warning", games: "" };
    if (key === "minerva" && install.ether?.debrid === false) return { id: key, source, state: "Needs a debrid service", variant: "warning", games: "" };
    // @end-full
    const found = totals.by[source] ?? 0;
    // Never 0 of what is not counted yet: a fresh install read as four empty sources.
    // @full-only
    const uncounted = totals.waiting > 0 || (key === "minerva" && totals.beforeDebrid > 0);
    // @end-full
    // @marketplace const uncounted = totals.waiting > 0;
    const games = totals.counted === 0 ? "Not checked yet" : !uncounted ? grouped(found) : found > 0 ? `${grouped(found)} so far` : "Checking";
    return { id: key, source, state: "On", variant: "success", games };
  });
  // The sources a source plugin reads, by the names it gives them.
  // @marketplace for (const [source, found] of Object.entries(totals.by)) {
  // @marketplace   if (!rows.some((row) => row.source === source)) rows.push({ id: `listed:${source}`, source, state: "On", variant: "success", games: totals.waiting > 0 ? `${grouped(found)} so far` : grouped(found) });
  // @marketplace }
  if (install.ether !== null) {
    const { indexers, debrid } = install.ether;
    // @marketplace rows.push({ id: "sourcePlugin", source: "Retro Games Sources", state: install.ether.sourcePlugin ? "Installed" : "Not installed", variant: install.ether.sourcePlugin ? "success" : "outline", games: install.ether.sourcePlugin ? "Asked when you download" : "" });
    rows.push({ id: "indexers", source: "Your indexers", state: indexers > 0 ? `${grouped(indexers)} set up` : "Not set up", variant: indexers > 0 ? "success" : "outline", games: indexers > 0 ? "Searched when you download" : "" });
    rows.push({ id: "debrid", source: "Your debrid service", state: debrid ? "On" : "Not set up", variant: debrid ? "success" : "outline", games: debrid ? "Used when you download" : "" });
  }
  return rows;
}

/**
 * Where an advice row leads. A link cell is a plain link, so it carries the console's own prefix; the
 * settings tab and a setup step open by query (`docs/upstream/contract.md`).
 */
const DRAWER = `/ether/plugins/installed?plugin=${PLUGIN_ID}`;
const SOURCES = "/ether/sources";

/** What is left to set up, the most useful first; nothing that is already done. */
export function adviceRows(install: Install, totals: CensusTotals): Rows {
  const rows: Rows = [];
  // @full-only
  if (!install.enabled.includes("archive_org")) {
    rows.push({ id: "archive", what: "Turn on the Internet Archive", why: "Most games come from it, and it needs no account", href: `${DRAWER}&tab=setup` });
  }
  // @end-full
  if (!install.device) {
    rows.push({ id: "device", what: "Connect a device", why: "Turn on RomM in Apps, then add your Ether address followed by /romm in Grout or Argosy", href: `${DRAWER}&setupStep=device` });
  }
  // @full-only
  if (install.enabled.includes("archive_org") && (!install.account || install.refused)) {
    const unlocks = totals.login > 0 ? `Unlocks ${plural(totals.login, "more game")}. A free account is enough` : "Some games are for members only. A free account is enough";
    rows.push({
      id: "account",
      what: "Sign in to the Internet Archive",
      why: install.refused ? "Your sign-in was refused. Check the email and password" : unlocks,
      href: `${DRAWER}&setupStep=account`,
    });
  }
  // @end-full
  // @marketplace if (install.ether?.sourcePlugin === false) rows.push({ id: "sourcePlugin", what: "Install Retro Games Sources", why: "Finds downloads for most games", href: `${DRAWER}&setupStep=sourcePlugin` });
  // @marketplace if (install.ether?.sourcePlugin === true && totals.login > 0) rows.push({ id: "account", what: "Sign in to an account in Retro Games Sources", why: `Unlocks ${plural(totals.login, "more game")}. A free account is enough`, href: `/ether/plugins/installed?plugin=${PLUGIN_ID}-sources&setupStep=account` });
  if (install.ether !== null && install.ether.indexers === 0) {
    rows.push({ id: "indexers", what: "Add an indexer", why: totals.missing > 0 ? `Searches for the ${plural(totals.missing, "game")} not found yet` : "Another place to look for games", href: SOURCES });
  }
  if (install.ether !== null && !install.ether.debrid) {
    // @full-only
    const why = totals.debrid > 0 ? `Unlocks ${plural(totals.debrid, "more game")}, and often faster for large ones` : minervaOn(install.enabled) ? "Needed for Minerva, and often faster for large games" : "Often faster for large games";
    // @end-full
    // @marketplace const why = totals.debrid > 0 ? `Unlocks ${plural(totals.debrid, "more game")}, and often faster for large ones` : "Downloads the torrents that Retro Games Sources and your indexers find";
    rows.push({ id: "debrid", what: "Add a debrid service", why, href: SOURCES });
  }
  return rows;
}

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * The status line. Ether pulses `warn` and `error`, so those are for what needs the owner or is under
 * way; something optional that is not set up is `off`.
 */
export function statusItems(phase: Phase, install: Install, failures: readonly FailureGroup[], now: number): Rows {
  const catalogue: Record<Phase, [string, string]> = {
    new: ["off", "Not built yet"],
    building: ["warn", "Building"],
    failed: ["error", "Needs attention"],
    ready: ["ok", "Up to date"],
    updating: ["ok", "Checking for updates"],
  };
  const recent = failures.filter((group) => now - group.last < WEEK_MS).length;
  const item = (label: string, [level, value]: [string, string]): Record<string, string> => ({ level, label, value });
  // @full-only
  const archive: [string, string] = !install.enabled.includes("archive_org")
    ? ["off", "Turned off"]
    : install.refused
      ? ["warn", "Sign-in refused"]
      : install.account
        ? ["ok", "Account saved"]
        : ["off", "Not signed in"];
  // @end-full
  return [
    item("Catalogue", catalogue[phase]),
    item("Device", install.device ? ["ok", "Connected"] : ["off", "Not connected"]),
    // @full-only
    install.enabled.length === 0 ? item("Sources", ["error", "All turned off"]) : item("Internet Archive", archive),
    // @end-full
    item("Problems", recent > 0 ? ["warn", `${grouped(recent)} this week`] : ["ok", "None this week"]),
  ];
}

/** The stored counts and failures the page reads. */
export async function healthRecords(kv: KvService, now: number): Promise<{ census: Record<string, PlatformCensus>; failures: FailureGroup[] }> {
  return { census: await readCensus(kv), failures: await readFailures(kv, now) };
}
