// The catalogue's regression guard: a new build against the release it would replace, platform by
// platform, before `scripts/build-catalogue-local.sh --publish` uploads it.
//
//   node scripts/catalogue-guard.ts <previous-dir> <new-dir> [--hold] [--accept-drop <slug>[:<field>]]... [--notes <file>]
//
// Each platform's census (`census`) is read off the files of one build alone, so the release being
// replaced and the new build are counted by the same code: its games, the games with a copy the
// catalogue itself names, the copies each source the catalogue holds names, and the games with
// metadata. A count that falls by more than `DROP_SHARE` of its last value and by more than
// `DROP_FLOOR`, or by more than `DROP_GAMES` whatever its share, fails the guard, naming the platform
// and the field; so does a platform the new build lacks. `--accept-drop <slug>` accepts every drop of a
// platform (its removal too), `--accept-drop <slug>:<field>` one field's. The table of every platform
// whose counts moved is printed, and with `--notes` written as Markdown for the release notes, with
// the drops that were accepted. An `--accept-drop` whose slug is no platform of either build, or whose
// field the guard does not report for that platform, is refused before anything is compared, with the
// slugs or fields close to it: slugs are the pinned ones (`dc`, not `dreamcast`).
//
// Two fields follow the previous build's files into the new one, since a count can stand still while names
// go wrong (ADR-0116): `files carried over`, still listed (as their own, as another copy under the same title,
// or with a corrected checksum under the same name), and `regions carried over`, still under a title naming a region. They fail past 1%.
//
// Rises are judged too (`isRise`): junk listed as games adds to a count, as the 672 Amiga floppy tracks all
// named `Falcon` did. `games` past 5% or 1,000, and three fields that should not grow: the most `games under
// one name`, `labels missing` (a prototype's, beta's or demo's title without it) and `titles like file names`.
// A platform new to the catalogue has nothing to rise from.
//
// **`--hold`** puts a platform that fails back to its previous build (`holdPlatforms`), so one source
// gone wrong neither ships nor stops the other platforms. It is compared again at every build and let
// go when it passes, or when its drop is accepted. A platform the plugin no longer builds is not held.
//
// Exits 1 when a drop is neither accepted nor held, 0 otherwise; 2 on a usage error or an `--accept-drop` naming nothing.
//
// **What it cannot see.** archive.org's sets and Minerva's listings are matched to games by name at play
// time, from indexes an install builds (`providers/collections.ts`, `providers/minerva.ts`): no file of
// the catalogue records them, so their coverage is not counted here. A host changing under them (Minerva
// lower-casing its names broke every Minerva play while every count here stood still) is the upstream
// drift check's to catch (`scripts/upstream-drift.ts`), which `build-catalogue-local.sh` runs first.

import { copyFileSync, existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { unpackGames } from "../src/sources/games-codec.ts";
import { idsOf, prebuiltBlobName, prebuiltIndexName, prebuiltMetaName, type PrebuiltIndex, type PrebuiltPlatform } from "../src/sources/prebuilt.ts";
import { prebuiltLibraryName, type LibraryFile } from "../src/sources/software-library.ts";
import { prebuiltMinervaName, type MinervaDigest } from "../src/sources/minerva-digests.ts";
import { displayName, resolvePlatform } from "../src/sources/platforms.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { regionsIn } from "../src/sources/titles.ts";

/** A drop under this share of the last value is noise: dumps are re-grouped and renamed every week. */
export const DROP_SHARE = 0.05;
/** A drop of this many or fewer never fails on its share alone: a 3-game platform losing one is not a regression. */
export const DROP_FLOOR = 5;
/** A drop of more than this fails whatever its share, so a large platform cannot lose a source unseen. */
export const DROP_GAMES = 50;
/** The previous build's files, and those of them under a title naming a region, still so in the new one. */
export const CARRIED_FIELDS = ["files carried over", "regions carried over"] as const;
/** The share of them that may go: a source going wrong moves whole groups, a week's corrections a few names. */
export const CARRIED_SHARE = 0.01;

/** One platform's counts, by field; null where the file a field is read from could not be read. */
export type Census = Record<string, number | null>;

/** What a naming fault adds to: counted from the games' titles, judged when they rise. */
export const NAME_FIELDS = ["games under one name", "labels missing", "titles like file names"] as const;
/** `games` may rise by this many whatever the share; and this many games may share a name. */
export const RISE_GAMES = 1000;
export const SAME_NAME = 25;
const STATUS = /\((?:[^()]*\b)?(proto(?:type)?|beta|demo|sample|kiosk|preview)\b[^()]*\)/i;
const FILE_NAME = /[\\_]|\d{2}\.\d$|\.(?:bin|iso|cue|raw|zip|7z|chd)$/i;

/** The fields, in the order the table shows them. */
export const FIELDS = [
  "games",
  "with a named copy",
  "Software Library",
  "Minerva page SHA-1s",
  "NoPayStation",
  "TDC",
  "No-Intro",
  "Redump",
  "TOSEC",
  "En-ROMs",
  "MAME",
  "metadata",
  ...CARRIED_FIELDS,
  ...NAME_FIELDS,
] as const;

/** The DAT groups a platform's source header counts (`ingest.ts`), summed into one field each. */
const HEADER_SOURCES: ReadonlyArray<[field: string, names: readonly string[]]> = [
  ["No-Intro", ["NoIntros", "No-Intro"]],
  ["Redump", ["Redump"]],
  ["TOSEC", ["TOSEC"]],
  ["En-ROMs", ["En-ROMs"]],
  ["MAME", ["MAME"]],
];

/** The archive.org item file lists a platform's games are all files of (`item-files.ts`), by field. */
const ITEM_FILE_SOURCES: ReadonlyArray<[field: string, url: RegExp]> = [["TDC", /\/Total_DOS_Collection_/]];

/** Records per DAT group in a source header, both the source's own and those added after it. */
export function headerCounts(header: string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [field, names] of HEADER_SOURCES) {
    let sum = 0;
    for (const name of names) {
      for (const match of header.matchAll(new RegExp(`(?:^|[\\s,+-])${name.replace(/-/g, "\\-")} (\\d+)`, "g"))) sum += Number(match[1]);
    }
    if (sum > 0) out[field] = sum;
  }
  return out;
}

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

/** Every platform's census in the build at `dir`; null when it holds no `catalogue.json`. */
export function census(dir: string): Record<string, Census> | null {
  const index = readJson<PrebuiltIndex>(join(dir, prebuiltIndexName()));
  if (index === null) return null;
  const out: Record<string, Census> = {};
  for (const [slug, entry] of Object.entries(index.platforms)) {
    const row: Census = { games: entry.games, metadata: entry.metadata.games };
    const file = readJson<PrebuiltPlatform>(join(dir, prebuiltMetaName(slug)));
    if (file !== null) Object.assign(row, headerCounts(file.meta.source.header));
    for (const [field, url] of ITEM_FILE_SOURCES) if (file !== null && url.test(file.meta.source.url)) row[field] = entry.games;

    const library = entry.library === undefined ? [] : readJson<LibraryFile[]>(join(dir, prebuiltLibraryName(slug)));
    const minerva = entry.minerva === undefined ? [] : readJson<MinervaDigest[]>(join(dir, prebuiltMinervaName(slug)));
    if (entry.library !== undefined) row["Software Library"] = library === null ? null : library.length;
    if (entry.minerva !== undefined) row["Minerva page SHA-1s"] = minerva === null ? null : minerva.length;

    // The games themselves, for the ones with a copy the catalogue names and the PSN packages.
    const named = new Set([...(library ?? []).map((copy) => copy[3]), ...(minerva ?? []).map((copy) => copy[3])].map((sha1) => sha1.toLowerCase()));
    const games = gamesOf(dir, slug, file);
    if (games === null) {
      row["with a named copy"] = null;
      row.NoPayStation = null;
      out[slug] = row;
      continue;
    }
    const itemFiles = ITEM_FILE_SOURCES.some(([, url]) => file !== null && url.test(file.meta.source.url));
    let withCopy = 0;
    let psn = 0;
    for (const game of games) {
      const isPsn = game.title.endsWith("(PSN)");
      if (isPsn) psn += 1;
      if (isPsn || itemFiles || game.parts.some((part) => [part.sha1, ...(part.altSha1 ?? [])].some((sha1) => named.has(sha1.toLowerCase())))) withCopy += 1;
    }
    row["with a named copy"] = withCopy;
    if (psn > 0) row.NoPayStation = psn;
    Object.assign(row, nameCounts(games));
    out[slug] = row;
  }
  return out;
}

/** {@link NAME_FIELDS} of a platform's games. */
function nameCounts(games: NonNullable<ReturnType<typeof gamesOf>>): Census {
  const named = new Map<string, number>();
  let unlabelled = 0;
  let files = 0;
  for (const { title, parts } of games) {
    named.set(title, (named.get(title) ?? 0) + 1);
    if (STATUS.test(parts[0]?.rom ?? "") && !STATUS.test(title)) unlabelled += 1;
    if (FILE_NAME.test(title)) files += 1;
  }
  let most = 0;
  for (const count of named.values()) most = Math.max(most, count);
  return { "games under one name": most, "labels missing": unlabelled, "titles like file names": files };
}

/** A platform's games read off its blob, or null when it is missing or in another layout. */
function gamesOf(dir: string, slug: string, file: PrebuiltPlatform | null): ReturnType<typeof unpackGames> | null {
  const layout = file?.meta.blob;
  const path = join(dir, prebuiltBlobName(slug));
  if (layout === undefined || !existsSync(path)) return null;
  try {
    const blob = readFileSync(path);
    return layout.games.flatMap(([offset, length]) => unpackGames(blob.subarray(offset, offset + length).toString("latin1")));
  } catch {
    return null;
  }
}

/** Add {@link CARRIED_FIELDS} to both builds' rows, for every platform both hold and can be read. */
export function addCarriedOver(previousDir: string, newDir: string, before: Record<string, Census>, after: Record<string, Census>): void {
  for (const slug of Object.keys(before)) {
    const row = after[slug];
    if (row === undefined) continue;
    const [old, now] = [previousDir, newDir].map((dir) => gamesOf(dir, slug, readJson<PrebuiltPlatform>(join(dir, prebuiltMetaName(slug)))));
    if (!old || !now) continue;
    const titles = titlesByFile(now, false);
    const copies = titlesByFile(now, true);
    // A file its dumpers corrected has another checksum under the same name: still that file.
    const names = new Map(now.flatMap((game) => game.parts.map((part) => [part.rom.toLowerCase(), new Set([game.title])] as const)));
    const romOf = new Map(old.flatMap((game) => game.parts.map((part) => [part.sha1, part.rom.toLowerCase()] as const)));
    const named = (list: ReadonlySet<string> | undefined): boolean => [...(list ?? [])].some((title) => regionsIn(title).length > 0);
    let files = 0;
    let kept = 0;
    let regions = 0;
    let keptRegions = 0;
    for (const [sha1, was] of titlesByFile(old, false)) {
      files += 1;
      const is = titles.get(sha1) ?? (copies.has(sha1) ? undefined : names.get(romOf.get(sha1)!));
      if (is !== undefined || [...was].some((title) => copies.get(sha1)?.has(title))) kept += 1;
      if (!named(was)) continue;
      regions += 1;
      if (named(is ?? copies.get(sha1))) keptRegions += 1;
    }
    Object.assign(before[slug]!, { "files carried over": files, "regions carried over": regions });
    Object.assign(row, { "files carried over": kept, "regions carried over": keptRegions });
  }
}

/** The titles each SHA-1 is listed under; with `copies`, as another good copy of a listed file. */
function titlesByFile(games: NonNullable<ReturnType<typeof gamesOf>>, copies: boolean): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const game of games) {
    for (const sha1 of game.parts.flatMap((part) => (copies ? (part.altSha1 ?? []) : [part.sha1]))) {
      if (sha1 === "") continue;
      const held = out.get(sha1);
      if (held === undefined) out.set(sha1, new Set([game.title]));
      else held.add(game.title);
    }
  }
  return out;
}

/** Whether the plugin still builds a platform; one it dropped is gone on purpose. */
function isBuilt(slug: string): boolean {
  return PINNED_PLATFORMS.some((platform) => platform.slug === slug && platform.url !== null && platform.format !== "none");
}

/**
 * Put `slugs` back to their previous build in `newDir`, files and entry. A platform whose new build took
 * an id one of them had (a game moved between the two) is put back with it, since the previous build
 * agreed with itself. `refused` could not be: the previous build is of another import format or lacks it.
 */
export function holdPlatforms(previousDir: string, newDir: string, slugs: readonly string[]): { held: string[]; refused: string[] } {
  const previous = readJson<PrebuiltIndex>(join(previousDir, prebuiltIndexName()));
  const index = readJson<PrebuiltIndex>(join(newDir, prebuiltIndexName()));
  if (previous === null || index === null || previous.ingestFormat !== index.ingestFormat) return { held: [], refused: [...slugs] };
  const idsAt = (dir: string, slug: string): number[] => idsOf(readJson<PrebuiltPlatform>(join(dir, prebuiltMetaName(slug)))?.ids ?? "");
  const holder = new Map(Object.keys(index.platforms).flatMap((slug) => idsAt(newDir, slug).map((id) => [id, slug] as const)));
  const refused = slugs.filter((slug) => previous.platforms[slug] === undefined);
  // Grows while it is walked: a platform added for one held is checked in turn.
  const held = new Set(slugs.filter((slug) => !refused.includes(slug)));
  for (const slug of held) {
    for (const id of idsAt(previousDir, slug)) {
      const other = holder.get(id);
      if (other === undefined || held.has(other)) continue;
      if (previous.platforms[other] === undefined) return { held: [], refused: [...slugs] };
      held.add(other);
    }
  }
  for (const slug of held) {
    const own = (name: string): boolean => name.startsWith(`${slug}.`);
    for (const name of readdirSync(newDir).filter(own)) rmSync(join(newDir, name));
    for (const name of readdirSync(previousDir).filter(own)) copyFileSync(join(previousDir, name), join(newDir, name));
    index.platforms[slug] = previous.platforms[slug]!;
  }
  writeFileSync(join(newDir, prebuiltIndexName()), JSON.stringify(index));
  return { held: [...held], refused };
}

/** One field of one platform whose count moved. */
export interface Change {
  slug: string;
  field: string;
  before: number | null;
  after: number | null;
  /** The drop fails the guard, before any acceptance. */
  regression: boolean;
  /** An `--accept-drop` names it. */
  accepted: boolean;
}

/** `<slug>` or `<slug>:<field>`, as `--accept-drop` takes it. */
export interface Acceptance {
  slug: string;
  field: string | null;
}

export function parseAcceptance(value: string): Acceptance {
  const at = value.indexOf(":");
  return at === -1 ? { slug: value, field: null } : { slug: value.slice(0, at), field: value.slice(at + 1) };
}

/** Edits between two strings (Levenshtein), for the near misses an `--accept-drop` suggests. */
function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const next = [i];
    for (let j = 1; j <= b.length; j += 1) next.push(Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1)));
    row = next;
  }
  return row[b.length]!;
}

/** The candidates close to `value`: the same but for case, containing it or contained, or a typo or two away. */
function near(value: string, candidates: readonly string[]): string[] {
  const lower = value.toLowerCase();
  return candidates.filter((candidate) => {
    const other = candidate.toLowerCase();
    return other === lower || other.includes(lower) || lower.includes(other) || distance(lower, other) <= Math.min(2, Math.floor(lower.length / 3));
  });
}

/** The fields the guard reports for one platform, in the table's order, `platform` last. */
function fieldsOf(...rows: ReadonlyArray<Census | undefined>): string[] {
  const present = rows.flatMap((row) => Object.keys(row ?? {}));
  return [...new Set([...FIELDS.filter((field) => present.includes(field)), ...present, "platform"])];
}

/**
 * Why each `--accept-drop` names nothing, or none. Its slug must be a platform of the build or the
 * baseline (`before`, null without one), as the guard spells it: the pinned slug, `dc` and not
 * `dreamcast`. Its field must be one the guard reports for that platform. An acceptance that matched
 * nothing would still be printed as accepted, reading as though it worked.
 */
export function acceptanceErrors(accepted: readonly Acceptance[], before: Record<string, Census> | null, after: Record<string, Census>): string[] {
  const slugs = [...new Set([...Object.keys(before ?? {}), ...Object.keys(after)])].sort();
  const errors: string[] = [];
  for (const entry of accepted) {
    const value = `${entry.slug}${entry.field === null ? "" : `:${entry.field}`}`;
    if (!slugs.includes(entry.slug)) {
      const resolved = resolvePlatform(entry.slug)?.slug;
      const named = slugs.filter((slug) => displayName(slug).toLowerCase().includes(entry.slug.toLowerCase()));
      const close = [...new Set([...(resolved !== undefined && slugs.includes(resolved) ? [resolved] : []), ...near(entry.slug, slugs), ...named])];
      errors.push(`--accept-drop \`${value}\`: \`${entry.slug}\` is not a platform of this build or the baseline${close.length === 0 ? "" : `; did you mean ${close.map((slug) => `\`${slug}\``).join(", ")}?`}`);
      continue;
    }
    if (entry.field === null) continue;
    const fields = fieldsOf(before?.[entry.slug], after[entry.slug]);
    if (fields.includes(entry.field)) continue;
    const close = near(entry.field, fields);
    errors.push(
      `--accept-drop \`${value}\`: \`${entry.field}\` is not a field the guard reports for ${entry.slug}${close.length === 0 ? "" : `; did you mean ${close.map((field) => `\`${field}\``).join(", ")}?`} (fields: ${fields.join(", ")})`,
    );
  }
  return errors;
}

/** Whether a fall from `before` to `after` is a regression. */
export function isRegression(before: number, after: number, field = ""): boolean {
  if ((NAME_FIELDS as readonly string[]).includes(field)) return false;
  const drop = before - after;
  if (drop <= 0) return false;
  if ((CARRIED_FIELDS as readonly string[]).includes(field)) return drop > DROP_FLOOR && drop > before * CARRIED_SHARE;
  return drop > DROP_GAMES || (drop > DROP_FLOOR && drop > before * DROP_SHARE);
}

/** Whether a count rose too far: junk listed as games, or names gone wrong. */
export function isRise(before: number, after: number, field: string): boolean {
  const rise = after - before;
  if (field === "games") return rise > RISE_GAMES || (rise > DROP_GAMES && rise > before * DROP_SHARE);
  if (field === "games under one name") return after > SAME_NAME && rise > before / 2;
  return (NAME_FIELDS as readonly string[]).includes(field) && rise > DROP_FLOOR && rise > before * DROP_SHARE;
}

/** Every count that moved, a platform gone as its field `platform`. */
export function compare(before: Record<string, Census>, after: Record<string, Census>, accepted: readonly Acceptance[] = []): Change[] {
  const accepts = (slug: string, field: string): boolean => accepted.some((entry) => entry.slug === slug && (entry.field === null || entry.field === field));
  const changes: Change[] = [];
  for (const slug of [...new Set([...Object.keys(before), ...Object.keys(after)])].sort()) {
    const old = before[slug];
    const now = after[slug];
    if (now === undefined) {
      changes.push({ slug, field: "platform", before: old?.games ?? null, after: null, regression: true, accepted: accepts(slug, "platform") || !isBuilt(slug) });
      continue;
    }
    const fields = [...new Set([...FIELDS, ...Object.keys(old ?? {}), ...Object.keys(now)])].filter((field) => (old ?? {})[field] !== undefined || now[field] !== undefined);
    for (const field of fields) {
      // A field the platform did not have was 0 before it; one it no longer has is 0 now.
      const was = old === undefined ? 0 : old[field] === undefined ? 0 : old[field];
      const is = now[field] === undefined ? 0 : now[field];
      if (was === is) continue;
      // An unreadable side is shown, never judged: the layout changed under the guard.
      const regression = was !== null && is !== null && (isRegression(was, is, field) || (old !== undefined && isRise(was, is, field)));
      changes.push({ slug, field, before: was, after: is, regression, accepted: regression && accepts(slug, field) });
    }
  }
  return changes;
}

const word = (change: Change): string => ((change.after ?? 0) > (change.before ?? 0) ? "rise" : "drop");

/** The changes as a Markdown table, every platform's together; a drop that fails is marked. */
export function table(changes: readonly Change[]): string {
  if (changes.length === 0) return "No count moved.";
  const cell = (value: number | null): string => (value === null ? "unread" : String(value));
  const lines = ["| Platform | Field | Before | After | Change | |", "| --- | --- | ---: | ---: | ---: | --- |"];
  for (const change of changes) {
    const delta = change.before === null || change.after === null ? "" : `${change.after - change.before > 0 ? "+" : ""}${change.after - change.before}`;
    const share = change.before === null || change.after === null || change.before === 0 ? "" : ` (${(((change.after - change.before) / change.before) * 100).toFixed(1)}%)`;
    const mark = change.field === "platform" ? (change.accepted ? "gone, accepted" : "**gone**") : change.regression ? (change.accepted ? `${word(change)} accepted` : `**${word(change)}**`) : "";
    lines.push(`| ${change.slug} | ${change.field} | ${cell(change.before)} | ${change.field === "platform" ? "" : cell(change.after)} | ${delta}${share} | ${mark} |`);
  }
  return lines.join("\n");
}

/** The guard's verdict and its Markdown, for the log and the release notes. */
export function report(changes: readonly Change[], accepted: readonly Acceptance[], baseline: string): { failed: Change[]; markdown: string } {
  const failed = changes.filter((change) => change.regression && !change.accepted);
  const out = [`### Against ${baseline}`, ""];
  out.push(
    failed.length === 0
      ? "No count moved past the guard's threshold."
      : `**${failed.length} counts past the guard's threshold:** ${failed.map((change) => `${change.slug} ${change.field}`).join(", ")}.`,
  );
  if (accepted.length > 0) out.push("", `Accepted for this build: ${accepted.map((entry) => `\`${entry.slug}${entry.field === null ? "" : `:${entry.field}`}\``).join(", ")}.`);
  out.push("", table(changes));
  return { failed, markdown: out.join("\n") };
}

export function main(argv: readonly string[]): number {
  const positional: string[] = [];
  const accepted: Acceptance[] = [];
  let notes: string | null = null;
  let hold = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === "--accept-drop" && argv[i + 1] !== undefined) accepted.push(parseAcceptance(argv[++i]!));
    else if (arg === "--notes" && argv[i + 1] !== undefined) notes = argv[++i]!;
    else if (arg === "--hold") hold = true;
    else if (arg.startsWith("-")) {
      console.error(`unknown option ${arg}`);
      return 2;
    } else positional.push(arg);
  }
  if (positional.length !== 2) {
    console.error("usage: node scripts/catalogue-guard.ts <previous-dir> <new-dir> [--hold] [--accept-drop <slug>[:<field>]]... [--notes <file>]");
    return 2;
  }
  const [previousDir, newDir] = positional as [string, string];
  const after = census(newDir);
  if (after === null) {
    console.error(`${newDir} holds no ${prebuiltIndexName()}`);
    return 2;
  }
  const before = census(previousDir);
  const baseline = readJson<PrebuiltIndex>(join(previousDir, prebuiltIndexName()));
  // Before the acceptances are checked: these are fields one can name.
  if (before !== null) addCarriedOver(previousDir, newDir, before, after);
  const errors = acceptanceErrors(accepted, before, after);
  if (errors.length > 0) {
    for (const error of errors) console.error(error);
    return 2;
  }
  if (before === null || baseline === null) {
    const markdown = "### No previous build\n\nThe guard had no release to compare this build with.";
    console.log(markdown);
    if (notes !== null) writeFileSync(notes, markdown + "\n");
    return 0;
  }
  const { failed, markdown: table } = report(compare(before, after, accepted), accepted, `catalogue-${baseline.ingestFormat}, built ${baseline.builtAt}`);
  const failing = [...new Set(failed.map((change) => change.slug))];
  const { held, refused } = hold ? holdPlatforms(previousDir, newDir, failing) : { held: [], refused: failing };
  const markdown = held.length === 0 ? table : `**Held at their last build:** ${held.map((slug) => `\`${slug}\``).join(", ")}. \`--accept-drop <slug>\` lets one go.\n\n${table}`;
  console.log(markdown);
  if (notes !== null) writeFileSync(notes, markdown + "\n");
  if (refused.length > 0) {
    console.error(`\nthe guard refuses this build: ${failed.filter((change) => refused.includes(change.slug)).map((change) => `${change.slug} ${change.field}`).join(", ")}; --accept-drop <slug>[:<field>] if the change was meant`);
    return 1;
  }
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
