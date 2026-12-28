// The ids games lost between two builds, and which game now holds each one's file (ADR-0112,
// `src/sources/former-ids.ts`), written into the new build's `catalogue.json`.
//
//   node scripts/catalogue-former-ids.ts <previous-dir> <new-dir>
//
// A lost id goes to the game holding the lost game's **largest** file, by SHA-1 (or CRC-32 and size
// where a DAT gives none): the small files of disc games, such as a silent track, are the same in many.
// Among several, one holding that file itself rather than another accepted copy of it (one title by two
// publishers was one game with both files, ADR-0126), then the one sharing the most files, then the same
// platform, then the lowest id. The previous build's own pairs are carried on, each followed to where its
// game went since. An id whose file no game holds is left out, and one that came back is dropped.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { FormerId } from "../src/sources/former-ids.ts";
import { idsOf, prebuiltIndexName, prebuiltMetaName, type PrebuiltIndex, type PrebuiltPlatform } from "../src/sources/prebuilt.ts";
import type { StoredGame } from "../src/sources/store.ts";
import { catalogueGames } from "./catalogue-games.ts";

type Part = Pick<StoredGame["parts"][number], "sha1" | "crc32" | "size" | "altSha1">;
export interface HeldGame {
  slug: string;
  id: number;
  parts: readonly Part[];
}

/** What a file is known by: its SHA-1s, or its CRC-32 and size. */
function keysOf(part: Part): string[] {
  const sha1s = [part.sha1, ...(part.altSha1 ?? [])].filter((sha1) => sha1 !== "").map((sha1) => sha1.toLowerCase());
  if (sha1s.length > 0) return sha1s;
  return part.crc32 !== "" && part.size !== null ? [`${part.crc32.toLowerCase()}:${part.size}`] : [];
}

/** The pairs the new build publishes. `games` need hold only games sharing a file with a lost one. */
export function formerIds(carried: readonly FormerId[], lost: readonly HeldGame[], games: Iterable<HeldGame>, isCurrent: (id: number) => boolean): FormerId[] {
  const holders = new Map<string, HeldGame[]>();
  for (const game of games) {
    for (const key of new Set(game.parts.flatMap(keysOf))) holders.set(key, [...(holders.get(key) ?? []), game]);
  }
  const moved = new Map<number, number>();
  for (const game of lost) {
    const largest = [...game.parts].sort((a, b) => (b.size ?? 0) - (a.size ?? 0))[0];
    if (largest === undefined || isCurrent(game.id)) continue;
    const shares = (other: HeldGame): number => {
      const keys = new Set(other.parts.flatMap(keysOf));
      return game.parts.filter((part) => keysOf(part).some((key) => keys.has(key))).length;
    };
    const own = keysOf({ ...largest, altSha1: [] })[0];
    const holdsOwn = (other: HeldGame): boolean => own !== undefined && other.parts.some((part) => keysOf(part).includes(own));
    const found = [...new Set(keysOf(largest).flatMap((key) => holders.get(key) ?? []))].sort(
      (a, b) => Number(holdsOwn(b)) - Number(holdsOwn(a)) || shares(b) - shares(a) || Number(b.slug === game.slug) - Number(a.slug === game.slug) || a.id - b.id,
    )[0];
    if (found !== undefined) moved.set(game.id, found.id);
  }
  const out = new Map<number, number>();
  for (const [former, target] of carried) {
    if (isCurrent(former)) continue;
    const now = isCurrent(target) ? target : moved.get(target);
    if (now !== undefined) out.set(former, now);
  }
  for (const [former, now] of moved) out.set(former, now);
  return [...out].sort((a, b) => a[0] - b[0]);
}

function readIndex(dir: string): PrebuiltIndex | null {
  const path = join(dir, prebuiltIndexName());
  return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as PrebuiltIndex) : null;
}

function platformIds(dir: string, slug: string): number[] {
  const path = join(dir, prebuiltMetaName(slug));
  return existsSync(path) ? idsOf((JSON.parse(readFileSync(path, "utf8")) as PrebuiltPlatform).ids) : [];
}

async function main(previousDir: string, newDir: string): Promise<void> {
  const index = readIndex(newDir);
  if (index === null) throw new Error(`no ${prebuiltIndexName()} in ${newDir}`);
  const previous = readIndex(previousDir);
  const slugs = Object.keys(index.platforms);
  const current = new Set<number>();
  for (const slug of slugs) for (const id of platformIds(newDir, slug)) current.add(id);

  const lost: HeldGame[] = [];
  for (const slug of Object.keys(previous?.platforms ?? {})) {
    if (platformIds(previousDir, slug).every((id) => current.has(id))) continue;
    for (const { id, parts } of (await catalogueGames(previousDir, slug)) ?? []) if (!current.has(id)) lost.push({ slug, id, parts });
  }
  const wanted = new Set(lost.flatMap((game) => game.parts.flatMap(keysOf)));
  const holding: HeldGame[] = [];
  if (wanted.size > 0) {
    for (const slug of slugs) {
      for (const { id, parts } of (await catalogueGames(newDir, slug)) ?? []) if (parts.some((part) => keysOf(part).some((key) => wanted.has(key)))) holding.push({ slug, id, parts });
    }
  }
  index.former = formerIds(previous?.former ?? [], lost, holding, (id) => current.has(id));
  writeFileSync(join(newDir, prebuiltIndexName()), JSON.stringify(index));
  const published = new Set(index.former.map(([former]) => former));
  const without = lost.filter((game) => !published.has(game.id)).length;
  console.log(`former ids: ${lost.length} of ${current.size} gone since the last build, ${lost.length - without} followed to the game holding their file, ${without} with none; ${index.former.length} published`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [previousDir, newDir] = process.argv.slice(2);
  if (previousDir === undefined || newDir === undefined) {
    console.error("usage: node scripts/catalogue-former-ids.ts <previous-dir> <new-dir>");
    process.exit(2);
  }
  await main(previousDir, newDir);
}
