// Which commit of retool's clone lists a catalogue build tells every install to read (ADR-0124), written
// into the new build's `catalogue.json`.
//
//   node scripts/catalogue-clone-lists.ts <previous-dir> <new-dir> [--accept] [--notes <file>]
//
// The commit the last build named is kept for {@link KEPT_MS}; then the newest one is tried on the games just
// built, against the one held, and taken when no platform's lists shrank and no platform's one release per
// game changed too much ({@link faults}). One that fails is tried again at every build, and `--accept`
// takes it. What was decided is appended to `--notes`; a refusal starts a line with `**Clone lists not
// moved**`, which `catalogue.yml` opens an issue on.
//
// Nothing here stops a build: when the lists cannot be read, the commit held is named again. GitHub is
// asked through `gh`, for each commit whole: its raw host answers GitHub's own machines 429.

import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { isListed } from "../src/sources/release-kinds.ts";
import { listedOf, oneGameOneRom, selectionFrom } from "../src/intake/one-game-one-rom.ts";
import {
  CLONE_LIST_SOURCE,
  CLONE_LISTS,
  SUPPORTED_LISTS,
  cloneListsFor,
  cloneMatcher,
  joinCloneLists,
  parseCloneList,
  parseLanguageMetadata,
  parseSupported,
  type CloneList,
} from "../src/sources/clonelists.ts";
import { prebuiltIndexName, type PrebuiltIndex } from "../src/sources/prebuilt.ts";
import { catalogueGames } from "./catalogue-games.ts";

/**
 * How long a commit is kept. Retool's groupings change a few times a year, its copy of RetroAchievements'
 * lists every week, and a platform whose lists changed is chosen again on every install.
 */
export const KEPT_MS = 28 * 24 * 60 * 60 * 1000;
/** The share of a list that may go, and of a platform's chosen releases that may change. */
export const LIST_SHARE = 0.1;
export const CHOICE_SHARE = 0.05;
/** A change of this many or fewer never fails: a few corrections move much of a small platform. */
export const CHANGE_FLOOR = 25;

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

/** One platform's lists in the repository checked out at `dir`, as an install reads them. */
export function listsAt(dir: string, slug: string): CloneList {
  const read = (folder: string, name: string): unknown => {
    const path = join(dir, folder, `${name}.json`);
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as unknown) : null;
  };
  const lists = cloneListsFor(slug).map((name): CloneList => {
    const metadata = read("metadata", name);
    const list = parseCloneList(read("clonelists", name));
    return metadata === null ? list : { ...list, languages: parseLanguageMetadata(metadata) };
  });
  const supported = (SUPPORTED_LISTS[slug] ?? []).flatMap((name) => parseSupported(read("retroachievements", name)));
  return joinCloneLists([{ ...lists[0]!, supported }, ...lists.slice(1)]);
}

/** An install's default choice, for an owner who reads English. */
const SELECTION = selectionFrom({ oneGameOneRom: { enabled: true, languages: ["En"] } });

/** Every platform's faults under the lists at `newer`, against those at `held`; and how many choices change in all. */
async function compareLists(held: string, newer: string, catalogue: string, slugs: readonly string[]): Promise<{ found: string[]; changed: number }> {
  const found: string[] = [];
  let total = 0;
  for (const slug of slugs) {
    if (CLONE_LISTS[slug] === undefined) continue;
    let after: CloneList;
    try {
      after = listsAt(newer, slug);
    } catch (caught) {
      found.push(`${slug}: ${caught instanceof Error ? caught.message : String(caught)}`);
      continue;
    }
    const before = listsAt(held, slug);
    const listed = listedOf(SELECTION);
    const games = ((await catalogueGames(catalogue, slug)) ?? []).filter((game) => isListed(game.kind, listed));
    const was = new Set(oneGameOneRom(games, SELECTION, cloneMatcher(before)).map((game) => game.id));
    const is = new Set(oneGameOneRom(games, SELECTION, cloneMatcher(after)).map((game) => game.id));
    const changed = Math.max([...was].filter((id) => !is.has(id)).length, [...is].filter((id) => !was.has(id)).length);
    total += changed;
    found.push(...faults(countsOf(before), countsOf(after), was.size, changed).map((fault) => `${slug}: ${fault}`));
  }
  return { found, changed: total };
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
  if (!accept && Date.parse(index.builtAt) - Date.parse(held.since) < KEPT_MS) return `Clone lists: ${held.ref}, held since ${held.since.slice(0, 10)}.`;

  const root = mkdtempSync(join(tmpdir(), "clone-lists-"));
  try {
    const newest = execFileSync("gh", ["api", `repos/${CLONE_LIST_SOURCE.repo}/commits/HEAD`, "--jq", ".sha"], { encoding: "utf8" }).trim();
    if (!/^[0-9a-f]{40}$/.test(newest)) throw new Error(`the newest commit read as ${newest.slice(0, 80)}`);
    if (newest === held.ref) return `Clone lists: ${held.ref}, still the newest.`;
    const { found, changed } = await compareLists(checkout(held.ref, root), checkout(newest, root), newDir, Object.keys(index.platforms));
    if (found.length > 0 && !accept) {
      return [`**Clone lists not moved** from ${held.ref} to ${newest}. Run the build with \`accept_drop: clone-lists\` to take it.`, "", ...found.map((line) => `- ${line}`)].join("\n");
    }
    name({ ref: newest, since: index.builtAt });
    return `Clone lists: moved from ${held.ref} to ${newest}; ${changed} chosen releases change${found.length > 0 ? ", accepted" : ""}.`;
  } catch (caught) {
    return `**Clone lists not moved** from ${held.ref}: ${caught instanceof Error ? caught.message.split("\n")[0] : String(caught)}`;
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
