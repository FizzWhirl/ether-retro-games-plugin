// Whether the install's set index holds a copy of a game, as 1G1R asks it at a publish (`preferSourced`).
//
// Read from local state only: the platform's set index, its digest and name buckets, already built from
// archive.org: checksums first, a bucket at a time (`heldExactly`), then names (`heldNamed`). A copy is a loose file with the
// game's checksum, a pack's loose member with its CRC-32 and size, or an archive the name lookup finds and
// `confidentArchive` accepts as this game (as `heldByName`), which is what a play would try; and a Minerva file whose page SHA-1, harvested by the catalogue build, is the
// game's. The debrid is not asked: a game only a name match on Minerva finds is kept as it was ranked,
// never swapped away from.

import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { CollectionIndexer, packedKey, type Holdings, type NamedAsk, type SetArchive } from "../providers/collections.ts";
import { storedIndex } from "../providers/minerva.ts";
import { memberBase, readsSoftwareList, softwareListNames } from "../providers/packs.ts";
import { minervaOn } from "../settings.ts";
import { BlobStore } from "../sources/blob.ts";
import type { StoredGame } from "../sources/store.ts";
import { confidentArchive } from "../sources/trusted.ts";
import { providerOptions } from "./provider-options.ts";

/**
 * The set index's build time when a publish may consult it (complete, and archive.org on), else null:
 * part of what a platform was published from, so a new index republishes it (`publishedSelection`).
 */
export async function sourcesBuiltAt(host: Host, slug: string): Promise<number | null> {
  const { enabled } = await providerOptions(host);
  if (enabled !== undefined && !enabled.includes("archive_org")) return null;
  return await new CollectionIndexer(host.kv, { blobs: new BlobStore(host, LIBRARY_KEY) }).builtAt(slug);
}

/** What a sourced question needs of a one-file game, as a plan keeps it: the game without its other fields. */
export type SourcedGame = Pick<StoredGame, "title" | "kind" | "setName" | "cloneOf"> & {
  parts: [Pick<StoredGame["parts"][number], "rom" | "size" | "crc32" | "sha1">];
};

/** A game as {@link SourcedGame}, or null for a set of several files, which is never asked about. */
export function sourcedGame(game: StoredGame): SourcedGame | null {
  const [part] = game.parts;
  if (part === undefined || game.parts.length !== 1) return null;
  return {
    title: game.title,
    ...(game.kind === undefined ? {} : { kind: game.kind }),
    ...(game.setName === undefined ? {} : { setName: game.setName }),
    ...(game.cloneOf === undefined ? {} : { cloneOf: game.cloneOf }),
    parts: [{ rom: part.rom, size: part.size, crc32: part.crc32, sha1: part.sha1 }],
  };
}

/**
 * Which of these games are held by checksum, from step `at` on: a loose file's SHA-1, or a pack's loose
 * member by CRC-32 and size (ADR-0100), which a play reads out of the pack and verifies. **With Minerva on,
 * its files whose page SHA-1 the catalogue build harvested count** (`minerva-digests.ts`): such a file is
 * the catalogue's file by its checksum, which a play serves through the debrid. `next` is the step to go on
 * from when `late` stopped it, null when every bucket was read. Null when there is no complete index to ask.
 */
export async function heldExactly<K>(
  host: Host,
  slug: string,
  games: ReadonlyMap<K, SourcedGame>,
  at: number,
  late: () => boolean,
): Promise<{ next: number | null; held: K[] } | null> {
  const bySha1 = new Map<string, K[]>();
  const byPacked = new Map<string, K[]>();
  const file = (map: Map<string, K[]>, key: string, game: K) => void (map.get(key)?.push(game) ?? map.set(key, [game]));
  for (const [key, { parts: [part] }] of games) {
    const sha1 = part.sha1.trim().toLowerCase();
    if (/^[0-9a-f]{40}$/.test(sha1)) file(bySha1, sha1, key);
    const packed = part.size !== null && part.size > 0 ? packedKey(part.crc32 ?? "", part.size) : "";
    if (packed !== "") file(byPacked, packed, key);
  }
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const wanted = { sha1: new Set(bySha1.keys()), packed: new Set(byPacked.keys()) };
  const matches = await new CollectionIndexer(host.kv, { blobs }).exactMatches(slug, blobs, wanted, at, late);
  if (matches === null) return null;
  const held = [...matches.sha1.flatMap((sha1) => bySha1.get(sha1)!), ...matches.packed.flatMap((key) => byPacked.get(key)!)];
  if (at === 0) {
    const { enabled } = await providerOptions(host);
    const minerva = enabled !== undefined && !minervaOn(enabled) ? null : await storedIndex(host, slug).catch(() => null);
    for (const { sha1 } of minerva?.files ?? []) for (const key of bySha1.get(sha1 ?? "") ?? []) held.push(key);
  }
  return { next: matches.next, held };
}

/** What names have said so far of each game: the place of the lookup that found it, and whether it is confidently the game. */
export type NamedSoFar<K> = Map<K, { place: number; held: boolean }>;

/**
 * Which of these games the set index's names find, from step `at` on, told to `found`: what {@link heldByName}
 * says of each, a bucket at a time for all of them. A game not in `found` once `next` is null has no copy.
 * Null when there is no complete index to ask.
 */
export async function heldNamed<K>(host: Host, slug: string, games: ReadonlyMap<K, SourcedGame>, found: NamedSoFar<K>, at: number, late: () => boolean): Promise<{ next: number | null } | null> {
  const listed = readsSoftwareList(slug);
  const asked = new Map<K, NamedAsk>();
  for (const [key, game] of games) asked.set(key, { title: game.title, wanted: game.parts[0].rom, kind: game.kind ?? null, short: listed ? softwareListNames(game) : [] });
  const blobs = new BlobStore(host, LIBRARY_KEY);
  return await new CollectionIndexer(host.kv, { blobs }).namedMatches(
    slug,
    blobs,
    asked,
    at,
    late,
    (key, place) => (found.get(key)?.place ?? Infinity) > place,
    (key, place, archive, short) => {
      const game = games.get(key)!;
      found.set(key, { place, held: short || confidentName(slug, game, game.parts[0], archive) });
    },
  );
}

/**
 * The archive the set index's name lookup finds for one of a game's files when its name is confidently
 * this game's, else null: asked by the health census, and by 1G1R a bucket at a time (`heldNamed`). **A pack member is
 * judged by its own name** (`memberBase`), as `nameScore` ranks it: its path in the pack
 * (`<zip>/<folders>/<member>`) is not a title, and judged whole every pack member read as another game.
 * No archive of a set in `skip` answers.
 */
export function heldByName(holdings: Holdings, slug: string, game: Omit<SourcedGame, "parts">, part: { rom: string }, skip?: ReadonlySet<string>): SetArchive | null {
  // A MAME software list's per-game ZIP by the game's short name (ADR-0108): no title names it.
  const listed = readsSoftwareList(slug) ? holdings.softwareList(softwareListNames(game), skip) : null;
  if (listed !== null) return listed;
  const named = holdings.named(game.title, part.rom, game.kind ?? null, skip);
  if (named === null) return null;
  return confidentName(slug, game, part, named) ? named : null;
}

function confidentName(slug: string, game: { title: string }, part: { rom: string }, named: SetArchive): boolean {
  return confidentArchive({ title: game.title, rom: part.rom, platformSlug: slug }, memberBase(named.name)) === null;
}
