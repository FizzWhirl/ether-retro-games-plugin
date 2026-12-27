// What to look at in a new catalogue build, for Claude Code or a person (`catalogue-review.yml`, ADR-0117):
// the platforms whose counts moved more than a week's corrections do, each with the counts and samples of
// the names lost, new and changed. Run on the build as made, before the guard holds anything.
//
//   node scripts/catalogue-review.ts <previous-dir> <new-dir> <out-dir>
//
// A platform is listed when the guard would refuse one of its counts, or when one moved a quarter of the
// way there (`isSuspicious`). `<out-dir>` gets `review.md`, and `previous/` and `built/` with the
// described platforms' files but IGDB's fields, which `catalogue-guard.ts` and `catalogue-games.ts` read. With nothing to look at it
// is not made.
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { prebuiltIndexName, type PrebuiltIndex } from "../src/sources/prebuilt.ts";
import type { StoredGame } from "../src/sources/store.ts";
import { addCarriedOver, census, compare, isRegression, isRise, table, type Change } from "./catalogue-guard.ts";
import { catalogueGames } from "./catalogue-games.ts";

/** How many of each kind of change are shown, spread evenly over all of them. */
const SAMPLES = 25;
/** The most platforms described; the rest are named. */
const PLATFORMS = 20;

/** Whether a count moved a quarter of the way to the guard's threshold, either way. */
export function isSuspicious({ before, after, field, regression }: Change): boolean {
  if (regression) return true;
  // 0 before it is a platform or a source the last build did not have: growth, not a fault.
  if (before === null || after === null || before === 0) return false;
  const far = before + (after - before) * 4;
  return isRegression(before, far, field) || isRise(before, far, field);
}

type Titles = Map<string, string>;

/** Each file's game title, by SHA-1; and the titles of the games holding it as another copy. */
function byFile(games: readonly StoredGame[]): { own: Titles; copies: Titles } {
  const own: Titles = new Map();
  const copies: Titles = new Map();
  for (const { title, parts } of games) {
    for (const part of parts) {
      if (part.sha1 !== "") own.set(part.sha1, title);
      for (const sha1 of part.altSha1 ?? []) copies.set(sha1, title);
    }
  }
  return { own, copies };
}

/** What became of the files of one platform between two builds, a line each. */
export function changes(before: readonly StoredGame[], after: readonly StoredGame[]): Record<"gone" | "joined" | "renamed" | "new", string[]> {
  const [was, is] = [byFile(before), byFile(after)];
  const out = { gone: new Set<string>(), joined: new Set<string>(), renamed: new Set<string>(), new: new Set<string>() };
  for (const [sha1, title] of was.own) {
    const now = is.own.get(sha1);
    const holder = is.copies.get(sha1);
    if (now === undefined && holder === undefined) out.gone.add(title);
    else if (now === undefined) out.joined.add(`${title} -> ${holder}`);
    else if (now !== title) out.renamed.add(`${title} -> ${now}`);
  }
  for (const [sha1, title] of is.own) if (!was.own.has(sha1) && !was.copies.has(sha1)) out.new.add(title);
  return { gone: [...out.gone], joined: [...out.joined], renamed: [...out.renamed], new: [...out.new] };
}

const HEADINGS = {
  gone: "Files no game has now",
  joined: "Files now another game's copy",
  renamed: "Files whose game has another title",
  new: "Files new to the platform",
} as const;

function samples(kind: keyof typeof HEADINGS, lines: readonly string[]): string[] {
  if (lines.length === 0) return [];
  const step = Math.max(1, lines.length / SAMPLES);
  const shown = Array.from({ length: Math.min(SAMPLES, lines.length) }, (_, n) => lines[Math.floor(n * step)]!);
  return ["", `${HEADINGS[kind]}: ${lines.length}${shown.length < lines.length ? `, ${shown.length} of them` : ""}`, "", "```text", ...shown.map((line) => line.replace(/`/g, "'")), "```"];
}

/** The platforms to look at in `newDir`, written to `outDir`; their slugs. */
export async function review(previousDir: string, newDir: string, outDir: string): Promise<string[]> {
  const [before, after] = [census(previousDir), census(newDir)];
  if (before === null || after === null) return [];
  addCarriedOver(previousDir, newDir, before, after);
  const moved = compare(before, after);
  const slugs = [...new Set(moved.filter(isSuspicious).map((change) => change.slug))];
  if (slugs.length === 0) return [];
  // The ones the guard refuses first, then those with the most games moved.
  const refused = new Set(moved.filter((change) => change.regression).map((change) => change.slug));
  const size = (slug: string): number => Math.abs((after[slug]?.games ?? 0) - (before[slug]?.games ?? 0));
  slugs.sort((a, b) => Number(refused.has(b)) - Number(refused.has(a)) || size(b) - size(a));

  const out = ["# Catalogue changes to look at", "", `Refused by the guard: ${slugs.filter((slug) => refused.has(slug)).join(", ") || "none"}.`];
  if (slugs.length > PLATFORMS) out.push("", `Not described below: ${slugs.slice(PLATFORMS).join(", ")}.`);
  for (const slug of slugs.slice(0, PLATFORMS)) {
    out.push("", `## ${slug}`, "", table(moved.filter((change) => change.slug === slug)));
    const found = changes((await catalogueGames(previousDir, slug)) ?? [], (await catalogueGames(newDir, slug)) ?? []);
    for (const kind of Object.keys(HEADINGS) as (keyof typeof HEADINGS)[]) out.push(...samples(kind, found[kind]));
  }

  const described = new Set(slugs.slice(0, PLATFORMS));
  for (const [from, name] of [[previousDir, "previous"], [newDir, "built"]] as const) {
    const to = join(outDir, name);
    mkdirSync(to, { recursive: true });
    for (const file of readdirSync(from)) if (described.has(file.split(".")[0]!) && !file.endsWith(".metadata.json")) copyFileSync(join(from, file), join(to, file));
    const index = JSON.parse(readFileSync(join(from, prebuiltIndexName()), "utf8")) as PrebuiltIndex;
    const platforms = Object.fromEntries(Object.entries(index.platforms).filter(([slug]) => described.has(slug)));
    writeFileSync(join(to, prebuiltIndexName()), JSON.stringify({ ...index, platforms }));
  }
  writeFileSync(join(outDir, "review.md"), out.join("\n") + "\n");
  return slugs;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [previousDir, newDir, outDir] = process.argv.slice(2);
  if (previousDir === undefined || newDir === undefined || outDir === undefined) {
    console.error("usage: node scripts/catalogue-review.ts <previous-dir> <new-dir> <out-dir>");
    process.exit(2);
  }
  const slugs = await review(previousDir, newDir, outDir);
  console.log(slugs.length === 0 ? "review: nothing moved enough to look at" : `review: ${slugs.join(", ")}`);
}
