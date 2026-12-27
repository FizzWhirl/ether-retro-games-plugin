// Item ids: derived from the platform and the game's own identity, not from position or order.
//
// A DAT revision that inserts a row shifts every position after it, so a position is the one
// thing a client's remembered id must not be. The id is a hash of the platform slug and the game's
// **full** title — region and revision included — so it depends on nothing but the game itself.
//
// The first version hashed the bare title (`titleKey`, which drops the region), so every regional
// release of a game had the same base and the first one the DAT happened to list took it. Measured
// live: after 3DO moved from MAME to Hasheous, `Captain Quazar (USA)` went from 1855669238 to
// 1490745954, and 1855669238 then named the Japan release. Saves are keyed by id, so a save would
// have attached to the other release.
//
// Collisions still happen — a 31-bit space over 200k titles misses about once in 4,000 by the
// birthday bound, and alternate dumps share a title — and they are settled by the games' own
// content (their file digests), never by which arrived first. See `assignIds`.

/**
 * zlib's CRC32 of a string (over UTF-16 code units, which equals zlib's for ASCII), masked
 * positive: the stable RomM platform id, and the hash game ids are built from.
 *
 * Lives here rather than in `romm/payload.ts` because the catalogue's ids are derived from it, and
 * the catalogue must not depend on the adapter that presents it.
 */
export function platformId(slug: string): number {
  // **Table-driven, one lookup per code unit.** The bit loop cost eight steps a character, and
  // every game id is one of these over `<slug>|<title>`: the largest per-game cost of assigning
  // ids in the guest. A code unit above 0xFF is folded into the table index exactly as the bit
  // loop folded it (only its low byte reaches the polynomial; its high bits shift through).
  let crc = 0xffffffff;
  for (let i = 0; i < slug.length; i += 1) {
    const code = slug.charCodeAt(i);
    if (code < 0x100) {
      crc = CRC_TABLE[(crc ^ code) & 0xff]! ^ (crc >>> 8);
    } else {
      crc ^= code;
      for (let bit = 0; bit < 8; bit += 1) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0 & 0x7fffffff;
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1;
    table[n] = c;
  }
  return table;
})();

/**
 * A title as an identity: lower case, accents and punctuation folded, every qualifier kept.
 *
 * `Captain Quazar (USA)` and `Captain Quazar (Japan)` are different keys; `Alien-3 (USA)` and
 * `Alien 3 (USA)` are one, so a source that punctuates differently does not move an id.
 */
export function identityKey(title: string): string {
  // ASCII has nothing to decompose and no marks, and is nearly every title: the two Unicode passes
  // are skipped for it, which leaves the same string.
  return (ASCII_ONLY.test(title) ? title : title.normalize("NFKD").replace(/\p{M}/gu, ""))
    .toLowerCase()
    .replace(/[^0-9a-z]+/g, " ")
    .trim();
}

const ASCII_ONLY = /^[\x00-\x7f]*$/;

/** A positive 31-bit id from the platform and the full title (region and revision included). */
export function stableId(platformSlug: string, title: string): number {
  return platformId(`${platformSlug}|${identityKey(title) || title.toLowerCase()}`);
}

/** What an id is derived from: the game's full title, and its content for tie-breaks. */
export interface IdSubject {
  title: string;
  /** A string fixed by the game's content: its sorted file hashes (`gameDigest`). */
  digest: string;
}

/** A game's files as one string: each part's SHA-1, or CRC32 and size when it has none, sorted. */
export function gameDigest(parts: readonly { sha1: string; crc32: string; size: number | null }[]): string {
  return parts
    .map((part) => (part.sha1 ? part.sha1.toLowerCase() : `${part.crc32.toLowerCase()}:${part.size ?? ""}`))
    .sort()
    .join(",");
}

/**
 * Ids for one platform's games, in the order given.
 *
 * **A game's id does not depend on the order of the list.** Where two games hash to the same base
 * — two dumps of one title, or two titles that collide by chance — the base goes to the one that
 * sorts first by (identity key, digest), and the other takes a suffix seeded by its own key and
 * digest. Importing the same games in any order gives each the same id.
 *
 * **Every base is reserved before any suffix is issued.** The first version tracked only the
 * bases it had seen, not the ids it had handed out, so the suffixed id of one title could be
 * exactly the base id of another (measured on Game Boy: 12 of 1,739 games shared an id, every pair
 * a sequel). Claiming bases first means a game whose base is unique keeps it whatever else is in
 * the list, so adding a release moves no existing game's id unless the newcomer collides with it —
 * about once in 4,000 additions to a large platform, and then only when the newcomer sorts first.
 *
 * The cost of a duplicate id is not cosmetic: `/api/roms/{id}` answers with whichever game owns
 * the bucket entry, and `/api/roms/{id}/content/{file}` then serves that game's bytes under the
 * other game's name.
 */
export function assignIds(
  platformSlug: string,
  games: readonly IdSubject[],
  /**
   * Ids other platforms already hold. **RomM ids are global** — `/api/roms/{id}` is answered by
   * `IndexStore.locate`, which takes the first platform holding the id — but the hash is only made
   * unique here, within one platform. A base another platform holds is therefore treated as taken,
   * and the game takes a suffix. Every id that does not collide is unchanged by this. Which
   * platform keeps a contested base does depend on which was imported first, but the hash includes
   * the slug, so that is a chance collision between unrelated games, never two releases of one.
   */
  reserved: { has(id: number): boolean } = new Set<number>(),
): number[] {
  const keys = games.map((game) => identityKey(game.title) || game.title.toLowerCase());
  const bases = keys.map((key) => platformId(`${platformSlug}|${key}`));
  /** Indexes in content order, so every walk below is independent of the order given. */
  const order = games
    .map((_, index) => index)
    .sort((a, b) => compare(keys[a]!, keys[b]!) || compare(games[a]!.digest, games[b]!.digest));

  /**
   * Every base in the list and every id issued; with `reserved`, what a suffix may not take.
   *
   * `reserved` is asked, never copied: it is every other platform's ids (`IndexStore.idsHeldElsewhere`,
   * a sorted run of ~190,000), and copying it into a `Set` was a per-id loop on every import.
   */
  const taken = new Set<number>(bases);
  const claimed = new Set<number>();
  const ids = new Array<number>(games.length).fill(0);
  const losers: number[] = [];

  for (const index of order) {
    const base = bases[index]!;
    if (!claimed.has(base) && !reserved.has(base)) {
      claimed.add(base);
      ids[index] = base;
    } else {
      losers.push(index);
    }
  }
  for (const index of losers) {
    const seed = `${platformSlug}|${keys[index]!}#${games[index]!.digest}`;
    let id = platformId(seed);
    for (let attempt = 2; taken.has(id) || reserved.has(id); attempt += 1) id = platformId(`${seed}#${attempt}`);
    taken.add(id);
    ids[index] = id;
  }
  return ids;
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
