// The files of a computer's Hasheous dump that are not games though nothing marks them so (ADR-0125).
//
// TOSEC files everything a machine ran, and its record's category says what: `Games`, `Diskmags`, `Music`.
// `releaseKind` reads that, but leaves a record with no category to its name, since on a console those are
// games. On the Commodore 64 most are disk magazines, music and group intros. The build has the whole dump, so
// it judges each such file by what the rest of the dump and LaunchBox say of its title.
import type { ReleaseKind } from "../src/sources/release-kinds.ts";
import { signaturesIn } from "../src/sources/hasheous.ts";

/** The platforms whose uncategorised TOSEC files are judged. */
export const JUDGED_PLATFORMS: ReadonlySet<string> = new Set(["c64"]);

const GAMES = new Set(["Games", "Homebrew", "Educational"]);
/** The categories that say a file is not a game. Any other (`Collections`, `Public Domain`) holds both, and says nothing. */
const OTHERS = new Set(["Animations", "Applications", "Cracktros", "Demos", "Diskmags", "Docs", "Firmware", "GEOS", "Graphics", "Intros", "Magazines", "Music", "Operating Systems", "Pokes", "Sources"]);
/** The kinds a fresh install lists: any other is already left out. */
const LISTED = new Set<ReleaseKind | undefined>([undefined, "fix", "translation"]);
/** A numbered disk or issue: `KGB Collection - Disk 051`, `Atrix #15`, `BugJam Box014 Disk052`. */
const NUMBERED_DISK = /#\s?\d|\b(?:Box|Disk) ?\d/i;
const NOT_A_GAME = /\b(?:demo|digi|intro|magazine|music|musix|muzak|slideshow|soundtrack)\b/i;
/** A publisher whose categorised files are at least this many, and this share not games, makes none. */
const PUBLISHER_FILES = 3;
const PUBLISHER_SHARE = 0.75;

/** One TOSEC file of the dump. */
interface TosecFile {
  title: string;
  publisher: string;
  /** A kind {@link LISTED} holds. */
  listed: boolean;
  /** What its categories say; null when it has none, or none that says. */
  game: boolean | null;
}

/** How many categorised files of a title, series or publisher are games, and how many are not. */
type Tally = Map<string, { games: number; others: number }>;

const titleOf = (name: string): string => name.replace(/^\d!/, "").split(/\s*[([]/)[0]!.trim();
const squash = (title: string): string => title.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
/** `Magic Disk 64 94-01` and `Atrix #15` without their number: `null` for a title that has none. */
function seriesOf(title: string): string | null {
  const bare = title.replace(/#\s?\d+.*$|\b\d\d-\d\d\b.*$|\b(?:Box|Disk) ?\d+.*$/i, "#");
  return bare === title ? null : `${squash(bare)}#`;
}
function gameOf(categories: readonly string[]): boolean | null {
  if (categories.some((category) => GAMES.has(category))) return true;
  return categories.some((category) => OTHERS.has(category)) ? false : null;
}
/** TOSEC writes `Title (date)(publisher)`; `-` is one it does not know. */
function publisherOf(name: string): string {
  const found = /\((?:19|20)[\dx]{2}(?:-[\dx]{2}){0,2}\)\(([^()]+)\)/.exec(name)?.[1]?.toLowerCase() ?? "";
  return found === "-" ? "" : found;
}

function* recordsOf(member: unknown): Generator<{ name: string; sha1: string; source: string; categories: string[] }> {
  const attributes = (member as { Attributes?: unknown } | null)?.Attributes;
  if (!Array.isArray(attributes)) return;
  for (const { Value: values } of attributes as Array<{ Value?: unknown }>) {
    if (!Array.isArray(values)) continue;
    for (const value of values as Array<Record<string, unknown>>) {
      const categories = (value?.Attributes as { categories?: unknown } | null | undefined)?.categories;
      yield {
        name: String(value?.Name ?? ""),
        sha1: String(value?.Sha1 ?? "").toLowerCase(),
        source: String(value?.SignatureSource ?? ""),
        categories: Array.isArray(categories) ? categories.map(String) : [],
      };
    }
  }
}

/**
 * The kind of each listed file that is not a game, by SHA-1: `demo` for magazines, music, intros and
 * tools, `pirate` for a hobbyist's numbered disks of copied games. Both stay in the catalogue, unlisted unless the
 * owner lists that kind. `isKnownGame` says whether another database has a game of that title.
 *
 * A file No-Intro or Redump also names is never judged, and one with no evidence either way stays a game.
 */
export function nonGames(members: Iterable<unknown>, isKnownGame: (titles: readonly string[]) => ReadonlySet<string>): Map<string, ReleaseKind> {
  const files = new Map<string, TosecFile[]>();
  const curated = new Set<string>();
  const titles: Tally = new Map();
  const series: Tally = new Map();
  const publishers: Tally = new Map();
  /** The numbered series TOSEC files under `Compilations - Games`: hobbyists' disks of copied games. */
  const copied = new Set<string>();
  const count = (tally: Tally, key: string | null, game: boolean): void => {
    if (key === null || key === "") return;
    const held = tally.get(key) ?? { games: 0, others: 0 };
    if (game) held.games += 1;
    else held.others += 1;
    tally.set(key, held);
  };
  const seen = new Set<string>();
  for (const member of members) {
    const kinds = new Map(signaturesIn(member).map((signature) => [`${signature.sha1}\t${signature.romName}`, signature.kind]));
    for (const { name, sha1, source, categories } of recordsOf(member)) {
      if (sha1 === "" || seen.has(`${source}\t${sha1}\t${name}`)) continue;
      seen.add(`${source}\t${sha1}\t${name}`);
      if (source === "NoIntros" || source === "Redump") {
        curated.add(sha1);
        count(titles, squash(titleOf(name)), true);
      }
      if (source !== "TOSEC") continue;
      const file: TosecFile = { title: titleOf(name), publisher: publisherOf(name), listed: LISTED.has(kinds.get(`${sha1}\t${name}`)), game: gameOf(categories) };
      const held = files.get(sha1);
      if (held === undefined) files.set(sha1, [file]);
      else held.push(file);
      if (file.game === null) continue;
      const numbered = seriesOf(file.title);
      if (numbered !== null && file.game && categories.includes("Compilations")) copied.add(numbered);
      count(titles, squash(file.title), file.game);
      count(series, numbered, file.game);
      count(publishers, file.publisher, file.game);
    }
  }

  const unknown = [...files].filter(([sha1, records]) => !curated.has(sha1) && records.every((record) => record.game === null));
  const known = isKnownGame([...new Set(unknown.flatMap(([, records]) => records.map((record) => record.title)))]);
  const isGame = ({ title, publisher }: TosecFile): boolean => {
    const numbered = seriesOf(title);
    if (numbered !== null) {
      const tally = series.get(numbered);
      return tally === undefined ? !NUMBERED_DISK.test(title) : tally.games > tally.others;
    }
    if (known.has(title)) return true;
    const named = titles.get(squash(title)) ?? { games: 0, others: 0 };
    if (named.games > 0 && named.others === 0) return true;
    if (named.others > 0 && named.games === 0) return false;
    const made = publishers.get(publisher) ?? { games: 0, others: 0 };
    if (made.others >= PUBLISHER_FILES && made.others / (made.games + made.others) >= PUBLISHER_SHARE) return false;
    return !NOT_A_GAME.test(title);
  };

  const out = new Map<string, ReleaseKind>();
  for (const [sha1, records] of files) {
    if (curated.has(sha1) || !records.some((record) => record.listed)) continue;
    const said = records.filter((record) => record.game !== null);
    const game = said.length > 0 ? said.some((record) => record.game) : records.some(isGame);
    if (!game) out.set(sha1, "demo");
    else if (records.every((record) => copied.has(seriesOf(record.title) ?? ""))) out.set(sha1, "pirate");
  }
  return out;
}
