// Which commit of retool's clone lists a catalogue build tells every install to read (ADR-0124), written
// into the new build's `catalogue.json`.
//
//   node scripts/catalogue-clone-lists.ts <previous-dir> <new-dir> [--accept] [--notes <file>]
//
// The commit the last build named is kept for {@link KEPT_MS}; then the newest one is tried on the games just
// built, against the one held, and taken when no platform's lists shrank too far and no platform's one release
// per game changed too much ({@link faults}). One that fails is tried again at every build, and `--accept`
// takes it, unless a list cannot be read: an install could not read it either.
//
// What was decided is appended to `--notes`. One not taken starts a line with `**Clone lists not`, which
// `catalogue.yml` opens an issue on. Nothing here stops a build: the commit held is named again. GitHub is asked
// through `gh`, for each commit whole: its raw host answers GitHub's own machines 429.

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { isListed } from "../src/sources/release-kinds.ts";
import { listedOf, oneGameOneRom, selectionFrom } from "../src/intake/one-game-one-rom.ts";
import { CLONE_LIST_SOURCE, CLONE_LISTS, cloneMatcher, readCloneLists, type CloneList } from "../src/sources/clonelists.ts";
import { prebuiltIndexName, type PrebuiltIndex } from "../src/sources/prebuilt.ts";
import { catalogueGames } from "./catalogue-games.ts";

/**
 * How long a commit is kept. Retool's groupings change a few times a year, its copy of RetroAchievements'
 * lists every week, and a platform whose lists changed is chosen again on every install.
 */
const KEPT_MS = 28 * 24 * 60 * 60 * 1000;
/** The share of a list that may go, and of a platform's chosen releases that may change. */
const LIST_SHARE = 0.1;
const CHOICE_SHARE = 0.05;
/** A change of this many or fewer never fails: a few corrections move much of a small platform. */
const CHANGE_FLOOR = 25;

/** What one platform's lists hold. */
export interface ListCounts {
  groups: number;
  languages: number;
  supported: number;
}

export function countsOf(list: CloneList): ListCounts {
  return { groups: list.groups.length, languages: Object.keys(list.languages ?? {}).length, supported: list.supported?.length ?? 0 };
}

/** Why a platform's newer lists should not be taken; empty when nothing is wrong with them. */
export function faults(before: ListCounts, after: ListCounts, kept: number, changed: number): string[] {
  const out: string[] = [];
  for (const field of ["groups", "languages", "supported"] as const) {
    const lost = before[field] - after[field];
    // A part that is gone whole is a file moved or emptied, however small.
    if ((before[field] > 0 && after[field] === 0) || (lost > CHANGE_FLOOR && lost > before[field] * LIST_SHARE)) out.push(`${field} ${before[field]} to ${after[field]}`);
  }
  if (changed > CHANGE_FLOOR && changed > kept * CHOICE_SHARE) out.push(`${changed} of ${kept} chosen releases change`);
  return out;
}

/** One platform's lists in the repository checked out at `dir`; throws for one that cannot be read. */
export function listsAt(dir: string, slug: string): CloneList {
  return readCloneLists(slug, ({ folder, name }) => {
    const path = join(dir, folder, `${name}.json`);
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as unknown) : null;
  });
}

/** An install's default choice, for an owner who reads English. */
const SELECTION = selectionFrom({ oneGameOneRom: { enabled: true, languages: ["En"] } });

interface Comparison {
  /** Lists at the newer commit that cannot be read. */
  unreadable: string[];
  faults: string[];
  /** How many chosen releases differ in all. */
  changed: number;
}

/** Every platform's lists at `newer` against those at `held`, tried on the catalogue's games. */
async function compareLists(held: string, newer: string, catalogue: string, slugs: readonly string[]): Promise<Comparison> {
  const out: Comparison = { unreadable: [], faults: [], changed: 0 };
  const listed = listedOf(SELECTION);
  for (const slug of slugs) {
    if (CLONE_LISTS[slug] === undefined) continue;
    let after: CloneList;
    try {
      after = listsAt(newer, slug);
    } catch (caught) {
      out.unreadable.push(`${slug}: ${messageOf(caught)}`);
      continue;
    }
    let before: CloneList = { name: "", lastUpdated: "", groups: [] };
    try {
      before = listsAt(held, slug);
    } catch {
      // The held commit lacks it: a file renamed since, or a platform new to the plugin. Nothing to lose.
    }
    const games = ((await catalogueGames(catalogue, slug)) ?? []).filter((game) => isListed(game.kind, listed));
    const chosen = (list: CloneList) => new Set(oneGameOneRom(games, SELECTION, cloneMatcher(list)).map((game) => game.id));
    const was = chosen(before);
    const is = chosen(after);
    const missing = (from: ReadonlySet<number>, other: ReadonlySet<number>) => [...from].filter((id) => !other.has(id)).length;
    const changed = Math.max(missing(was, is), missing(is, was));
    out.changed += changed;
    for (const fault of faults(countsOf(before), countsOf(after), was.size, changed)) out.faults.push(`${slug}: ${fault}`);
  }
  return out;
}

function messageOf(caught: unknown): string {
  return (caught instanceof Error ? caught.message : String(caught)).split("\n")[0]!;
}

/** The repository at `ref`, in a new folder of its own. */
function checkout(ref: string, root: string): string {
  const dir = mkdtempSync(join(root, "lists-"));
  const archive = join(root, `${ref}.tar.gz`);
  writeFileSync(archive, execFileSync("gh", ["api", `repos/${CLONE_LIST_SOURCE.repo}/tarball/${ref}`], { maxBuffer: 1024 * 1024 * 1024 }));
  execFileSync("tar", ["-xzf", archive, "-C", dir]);
  return join(dir, readdirSync(dir)[0]!);
}

async function main(previousDir: string, newDir: string, accept: boolean): Promise<string> {
  const path = join(newDir, prebuiltIndexName());
  const index = JSON.parse(readFileSync(path, "utf8")) as PrebuiltIndex;
  const previousPath = join(previousDir, prebuiltIndexName());
  const previous = existsSync(previousPath) ? (JSON.parse(readFileSync(previousPath, "utf8")) as PrebuiltIndex) : null;
  const held = previous?.cloneLists ?? { ref: CLONE_LIST_SOURCE.ref, since: index.builtAt };
  // Named before anything can fail: a build that names none leaves an install on what it has, but the next
  // build would count the time again.
  const name = (cloneLists: NonNullable<PrebuiltIndex["cloneLists"]>) => writeFileSync(path, JSON.stringify({ ...index, cloneLists }));
  name(held);
  if (previous === null) return `**Clone lists not checked**: the last build could not be read, so this one names the plugin's own commit, ${held.ref}. If the last build named a newer one, put it back with \`accept_drop: clone-lists\`.`;
  if (!accept && Date.parse(index.builtAt) - Date.parse(held.since) < KEPT_MS) return `Clone lists: ${held.ref}, held since ${held.since.slice(0, 10)}.`;

  const root = mkdtempSync(join(tmpdir(), "clone-lists-"));
  try {
    const newest = execFileSync("gh", ["api", `repos/${CLONE_LIST_SOURCE.repo}/commits/HEAD`, "--jq", ".sha"], { encoding: "utf8" }).trim();
    if (!/^[0-9a-f]{40}$/.test(newest)) throw new Error(`the newest commit read as ${newest.slice(0, 80)}`);
    if (newest === held.ref) return `Clone lists: ${held.ref}, still the newest.`;
    const { unreadable, faults: found, changed } = await compareLists(checkout(held.ref, root), checkout(newest, root), newDir, Object.keys(index.platforms));
    if (unreadable.length > 0 || (found.length > 0 && !accept)) {
      const next = unreadable.length > 0 ? "A list the plugin reads is missing or damaged there" : "Run the build with `accept_drop: clone-lists` to take it";
      return [`**Clone lists not moved** from ${held.ref} to ${newest}. ${next}.`, "", ...[...unreadable, ...found].map((line) => `- ${line}`)].join("\n");
    }
    name({ ref: newest, since: index.builtAt });
    return `Clone lists: moved from ${held.ref} to ${newest}; ${changed} chosen releases change${found.length > 0 ? `, accepted: ${found.join("; ")}` : ""}.`;
  } catch (caught) {
    return `**Clone lists not checked**, so ${held.ref} stands and the next build tries again: ${messageOf(caught)}`;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const accept = args.includes("--accept");
  const notesAt = args.indexOf("--notes");
  const notes = notesAt < 0 ? undefined : args[notesAt + 1];
  const [previousDir, newDir] = args.filter((arg, at) => !arg.startsWith("--") && (notesAt < 0 || at !== notesAt + 1));
  if (previousDir === undefined || newDir === undefined || (notesAt >= 0 && notes === undefined)) {
    console.error("usage: node scripts/catalogue-clone-lists.ts <previous-dir> <new-dir> [--accept] [--notes <file>]");
    process.exit(2);
  }
  const said = await main(previousDir, newDir, accept);
  console.log(said);
  if (notes !== undefined) appendFileSync(notes, `\n${said}\n`);
}
