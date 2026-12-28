// The catalogue Grout sees, backed by the KV index.
//
// `InMemoryCatalogue` exists for tests and the dev server; this is the real one.
// It is asynchronous because KV is, which is why the `Catalogue` interface allows
// a promise.
//
// Ids are stored with each game, derived at ingest by `sources/ids.ts`. Deriving
// them on read would mean reading every title in a platform to reproduce the
// collision suffixes, which is a whole-platform scan per page request.

import { displayName, resolvePlatform } from "./sources/platforms.ts";
import type { Catalogue, Game, Page, Platform, Part } from "./catalogue.ts";
import { CatalogueUnavailable } from "./catalogue.ts";
import { gameExternalId } from "./intake/items.ts";
import { platformId } from "./sources/ids.ts";
import { IndexStore, type StoredGame } from "./sources/store.ts";
import { parseQualifiers, searchWords } from "./sources/titles.ts";
import { argosySafe, fileSafe } from "./romm/names.ts";
import type { Visibility } from "./visibility.ts";
import type { KvService } from "./host.ts";

/** A platform's two times (ADR-0074), carried onto each of its games. */
interface Stamp {
  createdAt: string;
  updatedAt: string;
}

function toGame(slug: string, stored: StoredGame, stamp: Stamp | null): Game {
  const first = stored.parts[0];
  const { region, revision } = first
    ? { region: first.region, revision: first.revision }
    : parseQualifiers(stored.title);
  const parts: Part[] = stored.parts.map((part) => ({
    romName: part.rom,
    size: part.size ?? 0,
    crc32: part.crc32,
    md5: "",
    sha1: part.sha1,
  }));
  // One file keeps its own name; a set is named after the game, because there is
  // no single file to name it after and a client shows one title per item.
  const fsName = parts.length === 1 && first ? clientFileName(slug, stored.title, first.rom) : setFileName(stored.title);
  return {
    id: stored.id,
    platformSlug: slug,
    title: stored.title,
    fsName,
    ...(stored.setName === undefined || stored.setName === "" ? {} : { setName: stored.setName }),
    region,
    revision,
    parts,
    ...(stored.kind === undefined ? {} : { kind: stored.kind }),
    ...(stamp === null ? {} : stamp),
  };
}

/**
 * Platforms whose `.p8` files are cart images: libretro's PICO-8 DAT names PICOwesome's `X.p8.png`
 * carts `X.p8` (ADR-0094). Retro8 (`retro_load_game`) and FAKE-08 (`Cart::Cart`) tell a PNG cart by
 * its first bytes, but PICO-8 itself names its text carts `.p8` and its image carts `.p8.png`, and
 * Argosy runs it through PICO-8 for Android (`-run <path>`), so the client is given the cart's own name,
 * which every one of them opens.
 */
const PNG_CART_PLATFORMS: ReadonlySet<string> = new Set(["pico-8", "pico"]);

/**
 * The name a client is given for a one-file game: the file's own name when its extension is one the
 * platform uses, otherwise the title with the platform's first extension.
 *
 * **A MAME software list names a cartridge by its chip** (`dmg-n5e-0.u1`) or as `.bin`, and a RomM
 * client saves the download under `fs_name`, where an emulator front end picks a core by extension:
 * measured live, Game Boy games went to the device as `dmg-n5e-0.u1` and `foreman for real
 * (japan).bin`. The bytes are the same; only the name the device sees changes. The stored part keeps
 * the DAT's name, which is what sources are matched by.
 */
export function clientFileName(slug: string, title: string, rom: string): string {
  if (PNG_CART_PLATFORMS.has(slug) && /\.p8$/i.test(rom)) return fileSafe(`${rom}.png`);
  const extensions = resolvePlatform(slug)?.extensions ?? [];
  const dot = rom.lastIndexOf(".");
  const extension = dot > 0 ? rom.slice(dot + 1).toLowerCase() : "";
  const stem = dot > 0 ? rom.slice(0, dot) : rom;
  const named = saysNoGame(stem, title) ? `${title.trim()}${rom.slice(stem.length)}` : rom;
  // **A group Argosy would misread is written in the other brackets** (`argosySafe`): its sync reads
  // `(unl` or `(pirate` in the file name as an unlicensed release, so `Rick Dangerous (Unlimited Lives)`
  // was dropped by Exclude Unlicensed.
  if (extensions.length === 0 || extensions.includes(extension)) return fileSafe(argosySafe(named, undefined, false));
  // The platform's first extension is its usual one (`gb`, `nes`, `sfc`).
  return fileSafe(argosySafe(`${title.trim()}.${extensions[0]}`, undefined, false));
}

/** A disk's part and no more: `main`, `boot`, `disk_1`, `data disk 2`, `1`, `a`. */
const DISK_PART = /^(?:[a-d]|\d|(?:(?:main|boot|dis[ck]|sys|system|omake|program|data)[\s_-]*\d{0,2}[\s_-]*)+)$/i;

/**
 * Whether a file's name says nothing of its game, so the title names it instead. PC-98 lists sixteen games
 * whose one file is `main.fdi`: on a device each would replace the one before.
 */
function saysNoGame(stem: string, title: string): boolean {
  return DISK_PART.test(stem) && !title.toLowerCase().startsWith(stem.toLowerCase());
}

/**
 * The name a set is given, its folder's and its archive's: its title, with a group Argosy would misread
 * written in the other brackets (`argosySafe`) and nothing a device cannot save (`fileSafe`), as
 * {@link clientFileName} does for one file.
 */
export function setFileName(title: string): string {
  return fileSafe(argosySafe(title, undefined, false));
}

/** What a platform's publish record says: the external ids it published, and when it finished. */
export interface PublishedView {
  ids: readonly string[];
  /** The record's `at`, an ISO time; empty when the record has none. */
  at: string;
  /** A removal was cut off part-way and nothing published since: what Ether holds of it is not known. */
  leaving?: true;
}

/** Reads what a platform was last published with. `null` means "never published". */
export type PublishedReader = (slug: string) => Promise<PublishedView | null>;

/**
 * Published records this instance has parsed, by slug, with the exact value each came from.
 *
 * **Every browse read every platform's record afresh**: 73 records, 186,000 ids and 4.6 MB of JSON
 * parsed and made into sets for `/api/platforms`, and again for each search — measured in the guest
 * against a live library, 0.75 s of every such request. A record changes only when its platform
 * publishes, so the parse is kept with the value it came from and reused while KV still holds that
 * exact value; reading it is one host call and comparing it is a native string compare.
 */
const recordMemo = new Map<string, { raw: string; view: PublishedView | null; rev: string | null }>();
/** One set per remembered id list, so an unchanged record is not made into a set per request. */
const setMemo = new WeakMap<readonly string[], Set<string>>();

/**
 * A published record's ids less the games withheld for want of an account ({@link IndexCatalogue.withheld}),
 * by the record's list and the import that says which those are: the same list again, so the set and the
 * positions made from it are found too. An account saved asks for the record's own list instead.
 */
const withheldMemo = new WeakMap<readonly string[], { revision: string; ids: readonly string[] }>();

/** A published list less what a viewer's Rules hide, by the list and those ids: one viewer's a list. */
const ruledMemo = new WeakMap<readonly string[], { hidden: ReadonlySet<string>; set: Set<string> }>();

/** Each published set's positions in its platform's index (`publishedPositions`). */
const positionsMemo = new WeakMap<Set<string>, { slug: string; ref: string; positions: Int32Array }>();

/** Drop every remembered record. For tests, and harmless anywhere. */
export function forgetPublishedRecords(): void {
  recordMemo.clear();
}

/**
 * `publishedRecord` (`intake/publish.ts`), remembered per value: the same answer for the same
 * stored value, and the same array, so {@link IndexCatalogue} can reuse its set.
 *
 * With `revKey`, the record's revision (`publishRevKey`) is read first, a few bytes, and a
 * remembered record parsed under the same revision is answered without reading the record at all.
 * No revision, or a different one, reads the record as before. The revision is read before the
 * record, so a write between the two leaves an old revision beside the new record: the next read
 * finds a revision it has not seen and reads again.
 */
export function rememberedRecords(
  kv: Pick<KvService, "get">,
  key: (slug: string) => string,
  revKey?: (slug: string) => string,
): PublishedReader {
  return async (slug) => {
    const rev = revKey === undefined ? null : await kv.get(revKey(slug));
    const held = recordMemo.get(slug);
    if (rev !== null && held !== undefined && held.rev === rev) return held.view;
    const raw = await kv.get(key(slug));
    if (raw === null) {
      recordMemo.delete(slug);
      return null;
    }
    if (held !== undefined && held.raw === raw) {
      held.rev = rev;
      return held.view;
    }
    let view: PublishedView | null = null;
    try {
      const parsed = JSON.parse(raw) as { ids?: unknown; at?: unknown; leaving?: unknown };
      if (Array.isArray(parsed.ids)) {
        view = {
          ids: parsed.ids.filter((id): id is string => typeof id === "string"),
          at: typeof parsed.at === "string" ? parsed.at : "",
          ...(parsed.leaving === undefined ? {} : { leaving: true as const }),
        };
      }
    } catch {
      view = null;
    }
    recordMemo.set(slug, { raw, view, rev });
    return view;
  };
}

/** What a listing takes from a platform's metadata. */
interface PlatformEntry {
  label: string;
  games: number;
  builtAt: string;
}

export class IndexCatalogue implements Catalogue {
  private readonly store: IndexStore;
  /**
   * `published` is what makes the listing agree with the library.
   *
   * **1G1R is a selection applied at listing time** (`docs/titles.md`), and publish writes
   * only the selected items to Ether's store. The index still holds every record — it has
   * to, so a hidden variant stays resolvable when a client asks for it by id. So a browse
   * must subtract what publish did not surface, or the API answers with 37,898 games while
   * the library holds 37,601 and `/api/roms/identifiers` lists 33,924.
   *
   * Measured on a live install before this existed: 1G1R on hid 7 of `64dd`'s 25 games in
   * the console, and `/api/roms` still returned 25 — the setting looked broken because the
   * only surface it reached was the one nobody was reading.
   */
  private readonly published: PublishedReader | undefined;
  /** Every listed platform's metadata, read once per instance; it changes only on ingest. */
  private counts: Map<string, PlatformEntry> | null = null;
  /** The metadata of the platforms asked for by name ({@link entryOf}); null for one not listed. */
  private readonly entries = new Map<string, PlatformEntry | null>();
  /** One published-id set per platform per request. A browse walks a platform or two. */
  private readonly publishedSets = new Map<string, Set<string> | null>();
  /** The published records as read, before the viewer's Rules take anything out. */
  private readonly records = new Map<string, PublishedView | null>();
  /** The platforms read as having no published record: not one whose record could not be read. */
  private readonly neverPublished = new Set<string>();
  /** Each platform's times (ADR-0074), worked out once per instance. */
  private readonly stamps = new Map<string, Stamp | null>();
  /** How many of each platform's published ids the viewer's Rules hid, for `platforms()`. */
  private readonly hiddenCounts = new Map<string, number>();
  /** The requesting viewer's Rules, when the host can be asked (ADR-0025). */
  private readonly visibility: Visibility | null;
  /** Whether each platform's index blob is marked lost, read once per instance. */
  private readonly lostFlags = new Map<string, boolean>();

  /** The platforms the owner left out (`leftOutPlatforms`); read once per instance. */
  private readonly leftOut_: (() => Promise<ReadonlySet<string>>) | null;
  /** Whether an archive.org account is saved (`accountConfigured`); absent counts as saved. */
  // @full-only
  private readonly archiveAccount: (() => Promise<boolean>) | null;
  /** The answer of {@link archiveAccount}, read once per instance. */
  private accountSaved: boolean | null = null;
  /** Each platform's games that only an account could download, while none is saved, by id. */
  private readonly withheldIds = new Map<string, { ids: ReadonlySet<number>; revision: string }>();

  // @end-full
  /**
   * `archiveAccount` says whether an archive.org account is saved: without one, the games only
   * En-ROMs supplies (`PlatformMeta.accountOnly`, ADR-0091) are not answered by any lookup, as the
   * publish leaves them out, so nothing offers a game no source could download.
   */
  constructor(
    store: IndexStore,
    published?: PublishedReader,
    visibility?: Visibility | null,
    leftOutPlatforms?: () => Promise<ReadonlySet<string>>,
    // @full-only
    archiveAccount?: () => Promise<boolean>,
    // @end-full
  ) {
    this.store = store;
    this.published = published;
    this.visibility = visibility ?? null;
    this.leftOut_ = leftOutPlatforms ?? null;
    // @full-only
    this.archiveAccount = archiveAccount ?? null;
    // @end-full
  }

  /**
   * The platform's games that only an archive.org account could download, while none is saved: empty
   * with an account, or when the platform has none. Read once per platform per instance.
   */
  // @full-only
  private async withheld(slug: string): Promise<{ ids: ReadonlySet<number>; revision: string }> {
    const held = this.withheldIds.get(slug);
    if (held !== undefined) return held;
    let withheld = { ids: new Set<number>(), revision: "" };
    if (this.archiveAccount !== null) {
      const meta = await this.store.platform(slug).catch(() => null);
      const only = meta?.accountOnly ?? [];
      if (only.length > 0) {
        this.accountSaved ??= await this.archiveAccount().catch(() => false);
        if (!this.accountSaved) withheld = { ids: new Set(only), revision: `${meta!.builtAt}:${meta!.blob.ref}` };
      }
    }
    this.withheldIds.set(slug, withheld);
    return withheld;
  }

  // @end-full
  /** The published record, read once per instance; `null` for never published or unreadable. */
  private async record(slug: string): Promise<PublishedView | null> {
    if (this.published === undefined) return null;
    if (this.records.has(slug)) return this.records.get(slug) ?? null;
    let view: PublishedView | null = null;
    try {
      view = await this.published(slug);
      if (view === null) this.neverPublished.add(slug);
    } catch {
      view = null;
    }
    this.records.set(slug, view);
    return view;
  }

  /**
   * When this platform's games last changed for a client (ADR-0074): created at its last import,
   * updated at that or its last finished publish, whichever is later. `null` when neither is known.
   *
   * **A platform's time, not a game's.** What a client is shown of a game changes by an import
   * (titles, files) or a publish (which games 1G1R keeps, the clone list, the covers' host), and both
   * happen a platform at a time. Both times are read for a browse anyway: the import's from the
   * platform metadata, the publish's from the record the published set comes from.
   */
  private async stamp(slug: string): Promise<Stamp | null> {
    if (this.stamps.has(slug)) return this.stamps.get(slug) ?? null;
    // A lookup by id or hash reads the one platform's metadata, not every platform's counts.
    const builtAt =
      this.counts !== null
        ? (this.counts.get(slug)?.builtAt ?? "")
        : ((await this.store.platform(slug).catch(() => null))?.builtAt ?? "");
    const publishedAt = (await this.record(slug))?.at ?? "";
    const built = Date.parse(builtAt);
    const published = Date.parse(publishedAt);
    let stamp: Stamp | null = null;
    if (!Number.isNaN(built) || !Number.isNaN(published)) {
      const updatedAt = Number.isNaN(published) || (!Number.isNaN(built) && built >= published) ? builtAt : publishedAt;
      stamp = { createdAt: Number.isNaN(built) ? updatedAt : builtAt, updatedAt };
    }
    this.stamps.set(slug, stamp);
    return stamp;
  }

  /**
   * Whether this platform's games changed after `after` (epoch ms). A platform with no time counts
   * as changed: answering it again costs a client a page, and leaving it out could lose its games.
   */
  private async changedAfter(slug: string, after: number): Promise<boolean> {
    const stamp = await this.stamp(slug);
    return stamp === null || Date.parse(stamp.updatedAt) > after;
  }

  /**
   * What publish surfaced for this platform, or `null` for "unknown, show everything".
   *
   * Cached per instance because one browse reads the same platform several times (count,
   * then page), and because a failure to read the record must not fail the browse: an
   * unreadable published set is a platform whose selection we cannot state, which is the
   * same answer as never having published.
   */
  private async publishedSet(slug: string): Promise<Set<string> | null> {
    if (this.publishedSets.has(slug)) return this.publishedSets.get(slug) ?? null;
    const record = (await this.record(slug))?.ids ?? null;
    let ids = record;
    // **Games no source could download are not the library's**: without an archive.org account, the
    // ones only En-ROMs supplies leave the published set, or the whole index where the record cannot be
    // read, so every count, page, search and identifier list agrees with the publish.
    // @full-only
    const { ids: withheld, revision } = await this.withheld(slug);
    if (withheld.size > 0 && ids === null) {
      const all = await this.store.ids(slug);
      // None at all is an index that could not be read, which `externalIds` refuses to answer.
      if (all.length > 0) ids = all.filter((id) => !withheld.has(id)).map((id) => gameExternalId(slug, id));
    } else if (withheld.size > 0 && ids !== null) {
      let held = withheldMemo.get(ids);
      if (held?.revision !== revision) {
        const external = new Set([...withheld].map((id) => gameExternalId(slug, id)));
        held = { revision, ids: ids.filter((id) => !external.has(id)) };
        withheldMemo.set(ids, held);
      }
      ids = held.ids;
    }
    // @end-full
    let set: Set<string> | null = null;
    if (ids !== null) {
      // **The owner's Rules take their games out here**, so every count, page, search and
      // identifier list below agrees with them without knowing they exist (ADR-0025). Only a
      // published platform can lose games this way: Ether holds nothing else to apply a Rule to, and
      // calls what it does not hold not visible, which would tell a client to delete all of it.
      const hidden = this.visibility === null || record === null ? new Set<string>() : await this.visibility.hiddenAmong(slug, ids);
      if (hidden.size === 0) {
        set = setMemo.get(ids) ?? new Set(ids);
        setMemo.set(ids, set);
      } else {
        const held = ruledMemo.get(ids);
        if (held !== undefined && held.hidden.size === hidden.size && [...hidden].every((id) => held.hidden.has(id))) set = held.set;
        else ruledMemo.set(ids, { hidden, set: (set = new Set(ids.filter((id) => !hidden.has(id)))) });
      }
      this.hiddenCounts.set(slug, hidden.size);
    }
    this.publishedSets.set(slug, set);
    return set;
  }

  /**
   * The game, or `null` when the viewer's Rules hide it or it is withheld for want of an account ({@link withheld}).
   *
   * By id a game is looked up in the index, which keeps every record so a 1G1R variant stays
   * resolvable (by hash only a published one answers, {@link byHashHit}). A Rule is not 1G1R: a game the owner hid must answer 404 here, as
   * RomM does for a ROM it does not have, or a client that cached its id keeps opening it.
   */
  private async unlessHidden(game: Game): Promise<Game | null> {
    // A game only an archive.org account could download, while none is saved, is not answered either.
    // @full-only
    if ((await this.withheld(game.platformSlug)).ids.has(game.id)) return null;
    // @end-full
    if (this.visibility === null) return game;
    const externalId = gameExternalId(game.platformSlug, game.id);
    const hidden = await this.visibility.isHidden(game.platformSlug, externalId, async () =>
      ((await this.record(game.platformSlug))?.ids ?? []).includes(externalId),
    );
    return hidden ? null : game;
  }

  /**
   * How many games of this platform the library holds.
   *
   * The published set can name an id the index no longer has, so it is clamped to the
   * index count; over-reporting is the direction that makes a client ask for a page that
   * does not exist.
   */
  private kept(published: Set<string> | null, indexCount: number): number {
    return published === null ? indexCount : Math.min(published.size, indexCount);
  }

  async platformName(slug: string): Promise<string | null> {
    const entry = await this.entryOf(slug);
    return entry === null ? null : entry.label || displayName(slug);
  }

  /**
   * The platforms the owner took out: not listed, their games not paged, while their index stays for a
   * return (`leftOutPlatforms`). Ether's library drops them at the next maintenance run.
   */
  private async leftOut(): Promise<ReadonlySet<string> | null> {
    return this.leftOut_ === null ? null : await this.leftOut_().catch(() => null);
  }

  /** One platform's metadata, null for one not listed: one read, where {@link platformCounts} is one a platform. */
  private async entryOf(slug: string): Promise<PlatformEntry | null> {
    if (this.counts !== null) return this.counts.get(slug) ?? null;
    const held = this.entries.get(slug);
    if (held !== undefined) return held;
    let entry: PlatformEntry | null = null;
    if (!(await this.leftOut())?.has(slug) && slug in (await this.store.meta()).platforms) {
      const meta = await this.store.platform(slug);
      if (meta !== null) entry = { label: meta.label, games: meta.games, builtAt: meta.builtAt ?? "" };
    }
    this.entries.set(slug, entry);
    return entry;
  }

  private async platformCounts(): Promise<Map<string, PlatformEntry>> {
    if (this.counts) return this.counts;
    const out = new Map<string, PlatformEntry>();
    const leftOut = await this.leftOut();
    for (const meta of await this.store.platforms()) {
      if (leftOut?.has(meta.slug)) continue;
      out.set(meta.slug, { label: meta.label, games: meta.games, builtAt: meta.builtAt ?? "" });
    }
    this.counts = out;
    return out;
  }

  /** Called after an ingest so the next request sees the new platforms. */
  invalidate(): void {
    this.counts = null;
    this.entries.clear();
    this.stamps.clear();
    this.lostFlags.clear();
  }

  /**
   * Whether this platform's games cannot be listed now: its index blob is known to be gone
   * (`idx:v1:<slug>:lost`), or it was put back after a removal cut off part-way and is not written again
   * yet. The second read as a platform that published nothing, and `roms/identifiers` told a device to
   * delete all of it; listed whole instead, it would show what a Rule hides.
   *
   * **Nor one never published.** Imported and not yet written to Ether, only its index can be listed: every
   * hack, demo and cracked copy the settings and 1G1R leave out. Seen on a clean install of 1.0.0, where the
   * Commodore 64 listed 91,742 games until its publish ended and about 13,000 after. A record that could not
   * be *read* is not this: that platform is listed whole, as {@link publishedSet} says.
   *
   * Read from the flag, one KV read, not by probing the blob: a read that finds the blob gone sets
   * the flag itself (`IndexStore.readSpan`), and {@link page} looks again after its walk for exactly
   * that case. `fresh` re-reads a flag this instance already holds.
   */
  private async isLost(slug: string, fresh = false): Promise<boolean> {
    if (!fresh && this.lostFlags.has(slug)) return this.lostFlags.get(slug)!;
    let lost = false;
    try {
      lost = await this.store.lost(slug);
    } catch {
      lost = false;
    }
    lost ||= (await this.record(slug))?.leaving === true || (await this.unpublished(slug));
    this.lostFlags.set(slug, lost);
    return lost;
  }

  /** A platform of the catalogue Ether holds nothing of yet: it was imported and never published ({@link isLost}). */
  private async unpublished(slug: string): Promise<boolean> {
    await this.record(slug);
    return this.neverPublished.has(slug) && (await this.entryOf(slug)) !== null;
  }

  /** {@link Catalogue.unavailable}: every platform {@link isLost} answers true for, sorted. */
  async unavailable(): Promise<string[]> {
    const out: string[] = [];
    for (const slug of await this.slugs()) if (await this.isLost(slug)) out.push(slug);
    return out;
  }

  async platforms(): Promise<Platform[]> {
    const counts = await this.platformCounts();
    const out: Platform[] = [];
    for (const [slug, entry] of counts.entries()) {
      // **A platform whose games cannot be read is not listed** (ADR-0073), so the listing, every
      // page and `/api/roms/identifiers` agree. Left out rather than listed at 0: Argosy syncs every
      // listed platform and deletes the rows of one that pages empty, while an unlisted one it does
      // not sync at all and keeps as it was.
      if (await this.isLost(slug)) continue;
      // **The count a client displays is what the library holds**, not what the DAT listed.
      // They differ once 1G1R is on, and reporting the DAT count makes a client expect
      // variants that `/api/roms/identifiers` has just told it not to have. Measured live:
      // `64dd` reported 25 while 18 items existed.
      const records = this.kept(await this.publishedSet(slug), entry.games);
      // A platform whose every game a Rule hides is not on the device at all: a Rule on the
      // platform field is how an owner hides a console, and an empty entry is not hiding it. A
      // platform that published nothing of its own accord keeps its entry, as it always did.
      if (records === 0 && (this.hiddenCounts.get(slug) ?? 0) > 0) continue;
      out.push({ slug, name: (await this.platformName(slug))!, records });
    }
    return out.sort((a, b) => a.slug.localeCompare(b.slug));
  }

  /**
   * A page, with every platform whose index is lost left out of **both** `items` and `total`.
   *
   * Without a search this slices across platforms in order, reading only the shards the window
   * needs. With one it walks the matches in batches and stops once the window is filled.
   *
   * **Why out, and not 503** (ADR-0028). Before this a lost platform still counted in `total` and
   * contributed no items, so a page answered `total: 4000, items: []`, which no client reads
   * correctly. A 503 for the whole listing would stop every client's sync while one of 73 platforms
   * is rebuilt. Left out, the answer is consistent: Grout pages until a short page and stops;
   * Argosy treats a short page as the end and deletes nothing on it, reconciling deletions only
   * from `/api/roms/identifiers` — which answers 503 while any platform is lost (ADR-0073), so no
   * client is told to delete a lost platform's games.
   *
   * A blob found gone *during* the walk (evicted since anything last read it) is marked lost by the
   * read itself, so the walk is checked afterwards and run once more without it.
   *
   * **A page asked of a lost platform by name throws {@link CatalogueUnavailable}** (ADR-0073), which
   * the router answers 503: the platform is no longer listed, and an empty page would read as "this
   * platform has no games", which Argosy turns into deleting its rows. A failed fetch it reads as a
   * failed sync of that platform and deletes nothing.
   */
  async page(options: {
    platformSlug?: string;
    platformSlugs?: readonly string[];
    search?: string;
    updatedAfter?: number;
    offset: number;
    limit: number;
  }): Promise<Page> {
    // A list wins over a single slug, and both are sorted so paging is stable. Unknown slugs
    // are kept: they contribute nothing, which is the same answer as a platform with no games.
    const requested =
      options.platformSlugs !== undefined
        ? [...new Set(options.platformSlugs)].sort((a, b) => a.localeCompare(b))
        : options.platformSlug !== undefined
          ? [options.platformSlug]
          : await this.slugs();
    const named = options.platformSlugs !== undefined || options.platformSlug !== undefined;
    // A lost platform asked for by name is refused before the changes filter (ADR-0073), so a
    // changes pass filtered to it cannot read its absence as "nothing changed".
    if (named) {
      const lost: string[] = [];
      for (const slug of requested) if (await this.isLost(slug)) lost.push(slug);
      if (lost.length > 0) throw new CatalogueUnavailable(lost);
    }
    // **A changes pass walks only the platforms that changed** (ADR-0074), in the same slug order as
    // every other page. A platform that changes while a client pages keeps its place, or takes its
    // slug's place and repeats a few items; it never moves, which would skip the items after it.
    const after = options.updatedAfter;
    const wanted: string[] = [];
    for (const slug of requested) if (after === undefined || (await this.changedAfter(slug, after))) wanted.push(slug);
    const answer = await this.checkedPage(wanted, named, options);
    if (options.search === undefined || answer.total > 0) return answer;
    // **Nothing holds the search as typed, so its words are looked for**: a title is written
    // `God of War - Chains of Olympus`, and neither "god of war chains" nor the name with a colon found it.
    // Only then, so a search that finds something is as quick and as exact as it was.
    const words = searchWords(options.search);
    if (words.length === 0 || (words.length === 1 && words[0] === options.search.toLowerCase())) return answer;
    return await this.checkedPage(wanted, named, { ...options, words });
  }

  /** {@link pageOf} over the platforms still in Ether, read again if one was lost meanwhile. */
  private async checkedPage(
    wanted: readonly string[],
    named: boolean,
    options: { search?: string; words?: readonly string[]; offset: number; limit: number },
  ): Promise<Page> {
    let answer: Page = { items: [], total: 0 };
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const slugs: string[] = [];
      const lost: string[] = [];
      for (const slug of wanted) ((await this.isLost(slug)) ? lost : slugs).push(slug);
      if (named && lost.length > 0) throw new CatalogueUnavailable(lost);
      const read = new Set<string>();
      answer = await this.pageOf(slugs, options, read);
      let changed = false;
      for (const slug of read) if (await this.isLost(slug, true)) changed = true;
      if (!changed) break;
    }
    return answer;
  }

  private async pageOf(
    slugs: readonly string[],
    options: { search?: string; words?: readonly string[]; offset: number; limit: number },
    read: Set<string>,
  ): Promise<Page> {
    const needle = options.search?.toLowerCase();
    const items: Game[] = [];
    let total = 0;
    let skip = options.offset;

    for (const slug of slugs) {
      const indexCount = (await this.entryOf(slug))?.games ?? 0;

      // **A platform the needle is not in needs nothing more.** Its published set (a record to
      // read, and the viewer's Rules) only filters matches, and a global search finds most of 73
      // platforms empty: reading their records was a quarter of every search.
      const matched = needle === undefined ? null : await this.store.matches(slug, needle, options.words);
      if (matched !== null && matched.length === 0) {
        read.add(slug);
        continue;
      }
      const published = await this.publishedSet(slug);

      if (needle === undefined) {
        const kept = this.kept(published, indexCount);
        total += kept;
        if (skip >= kept) {
          skip -= kept;
          continue;
        }
        if (items.length >= options.limit) continue;
        read.add(slug);
        const stamp = await this.stamp(slug);
        if (published === null) {
          // Nothing to subtract: read the window directly. A record that could not be read, or a
          // catalogue with no records at all (the dev server).
          const take = options.limit - items.length;
          const stored = await this.store.games(slug, skip, take);
          for (const game of stored) items.push(toGame(slug, game, stamp));
          skip = 0;
          continue;
        }
        await this.collect(slug, published, skip, options.limit, items, stamp);
        skip = 0;
        continue;
      }

      // **The search index, when the platform has one.** Reading `<id>\t<title>` lines and
      // substring-testing them skips decoding every game, which is what made a global search
      // overrun a 30 s call: 42,203 games of `JSON.parse` in the guest.
      read.add(slug);
      if (matched !== null) {
        // 1G1R still decides which matches the library holds.
        const kept = published === null ? matched : matched.filter((id) => published.has(gameExternalId(slug, id)));
        total += kept.length;
        if (skip < kept.length && items.length < options.limit) {
          const window = kept.slice(skip, skip + (options.limit - items.length));
          // By id: `matches` answers ids, and `game` takes a position. Passing the id there
          // read a shard thousands past the end, so an indexed search listed nothing.
          const stamp = await this.stamp(slug);
          for (const game of await this.store.gamesByIds(slug, window)) {
            if (game !== null) items.push(toGame(slug, game, stamp));
          }
        }
        skip = Math.max(0, skip - kept.length);
        continue;
      }

      // No search lines to read (a store without them). Fall back to the walk rather than report
      // the title absent, because reporting a game missing is worse than being slow.
      let seen = 0;
      let offset = 0;
      const stamp = await this.stamp(slug);
      while (offset < indexCount) {
        const batch = await this.store.games(slug, offset, 500);
        if (batch.length === 0) break;
        for (const game of batch) {
          if (published !== null && !published.has(gameExternalId(slug, game.id))) continue;
          const title = game.title.toLowerCase();
          if (options.words === undefined ? !title.includes(needle) : !options.words.every((word) => title.includes(word))) continue;
          seen += 1;
          if (seen > skip && items.length < options.limit) items.push(toGame(slug, game, stamp));
        }
        offset += batch.length;
      }
      total += seen;
      skip = Math.max(0, skip - seen);
    }
    return { items, total };
  }

  /**
   * Fill `items` with the kept games of one platform, starting at position `skip`.
   *
   * Reads from the start because a published set is a membership test, not a position:
   * there is no way to ask the index for "the 40th game that is also in this set". Only
   * reached for a platform this page actually lands in, and it stops as soon as the page is
   * full, so a deep offset costs one pass over that platform and never over the others.
   */
  private async collect(
    slug: string,
    published: Set<string>,
    skip: number,
    limit: number,
    items: Game[],
    stamp: Stamp | null,
  ): Promise<void> {
    // **Straight to the window.** Walking the platform's games from the first, decoding each to test
    // it against the published set, cost a page in proportion to its offset: a client syncing the
    // whole library 100 at a time (Argosy) waited 15 s for a page at offset 60,000, and its sync of
    // 136,000 games ran for hours (measured live, 2026-11-25).
    const positions = await this.publishedPositions(slug, published);
    const window = positions.slice(skip, skip + (limit - items.length));
    for (const game of await this.store.gamesAtPositions(slug, Array.from(window))) {
      if (game !== null) items.push(toGame(slug, game, stamp));
    }
  }

  /**
   * Where a platform's published games sit in its index, in index order: worked out once from the
   * ids (numbers, no game decoded) and kept for as long as the same published set and index are.
   */
  private async publishedPositions(slug: string, published: Set<string>): Promise<Int32Array> {
    const meta = await this.store.platform(slug);
    const ref = meta?.blob?.ref ?? "";
    const held = positionsMemo.get(published);
    if (held !== undefined && held.slug === slug && held.ref === ref) return held.positions;
    const ids = await this.store.ids(slug);
    const out = new Int32Array(ids.length);
    let kept = 0;
    for (let at = 0; at < ids.length; at += 1) if (published.has(gameExternalId(slug, ids[at]!))) out[kept++] = at;
    const positions = out.slice(0, kept);
    positionsMemo.set(published, { slug, ref, positions });
    return positions;
  }

  /** {@link publishedSet} for a list made elsewhere, such as a series: the ids it may name, or null for any. */
  async listedIds(slug: string): Promise<ReadonlySet<string> | null> {
    if (await this.isLost(slug)) return new Set();
    return await this.publishedSet(slug);
  }

  /**
   * Every external id a client should hold for this platform.
   *
   * The published set when there is one. A platform never published throws, as a lost one does
   * ({@link isLost}): omitting it from `/api/roms/identifiers` is how a client is told to **delete all of
   * it**, and a device may hold its games (`snes`, live, had 3,677 items and no record after a deadline
   * killed its publish). A record that could not be read answers the whole index, as `page` does.
   */
  async externalIds(slug: string): Promise<string[]> {
    if ((await this.record(slug))?.leaving === true || (await this.unpublished(slug))) throw new CatalogueUnavailable([slug]);
    const published = await this.publishedSet(slug);
    if (published !== null) return [...published];
    const ids = await this.store.ids(slug);
    // **Never an empty list for a platform that has games** (ADR-0028). The ids come from
    // `idx:v1:taken` when it holds this revision, else from the blob; with the blob evicted and the
    // id record behind, `ids` answers nothing, and an identifiers list without the platform tells
    // every client to delete all of it. Throwing makes the route answer 503 instead.
    if (ids.length === 0 && (((await this.entryOf(slug))?.games ?? 0) > 0 || (await this.isLost(slug)))) {
      throw new CatalogueUnavailable([slug]);
    }
    return ids.map((id) => gameExternalId(slug, id));
  }

  /**
   * The game with this id, `null` when no platform holds it or a Rule hides it.
   *
   * Throws {@link CatalogueUnavailable} when the id is known (`idx:v1:taken` places it) but its
   * platform's index blob is gone: a 404 would read as "this ROM no longer exists".
   */
  async item(id: number): Promise<Game | null> {
    const location = await this.store.locate(id);
    if (!location) return null;
    const stored = await this.store.game(location.slug, location.gameId);
    if (stored === null && (await this.isLost(location.slug, true))) throw new CatalogueUnavailable([location.slug]);
    return stored ? this.unlessHidden(toGame(location.slug, stored, await this.stamp(location.slug))) : null;
  }

  async bySha1(sha1: string): Promise<Game | null> {
    return await this.byHashHit(await this.store.bySha1(sha1));
  }

  async byCrc32(crc32: string, size?: number): Promise<Game | null> {
    return await this.byHashHit(await this.store.byCrc32(crc32, size));
  }

  /**
   * The game a checksum names, or `null` when a Rule hides it or publish left it out.
   *
   * **Unlike a lookup by id, a lookup by hash answers only a published game.** A hash names one dump,
   * and a client asking it holds that file and will download what it is told: a 1G1R variant publish
   * left out has no Ether item, so its content route has nothing to stream. Nor has any game of a
   * platform never published.
   */
  private async byHashHit(hit: { slug: string; gameId: number } | null): Promise<Game | null> {
    if (!hit) return null;
    const stored = await this.store.game(hit.slug, hit.gameId);
    if (!stored) return null;
    const game = toGame(hit.slug, stored, await this.stamp(hit.slug));
    return (await this.isPublished(game)) ? this.unlessHidden(game) : null;
  }

  /**
   * Whether publish made this game an Ether item, so its download has something behind it: `false`
   * for a 1G1R variant its platform's published record leaves out and for a platform never published,
   * `true` when the record could not be read.
   */
  async isPublished(game: Game): Promise<boolean> {
    const published = (await this.record(game.platformSlug))?.ids;
    if (published === undefined) return !this.neverPublished.has(game.platformSlug);
    return published.includes(gameExternalId(game.platformSlug, game.id));
  }

  /** {@link Catalogue.slugOf}: only the metadata of the platform with that id is read. */
  async slugOf(id: number): Promise<string | null> {
    const slug = Object.keys((await this.store.meta()).platforms).find((held) => platformId(held) === id);
    return slug !== undefined && (await this.entryOf(slug)) !== null ? slug : null;
  }

  /** Every platform the index holds, whatever the viewer may see, in the order a listing walks them. */
  private async slugs(): Promise<string[]> {
    return [...(await this.platformCounts()).keys()].sort((a, b) => a.localeCompare(b));
  }
}
