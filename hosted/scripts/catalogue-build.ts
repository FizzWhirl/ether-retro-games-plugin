// One platform of the built catalogue, built in Node from sources already downloaded
// (`build-catalogue.ts` downloads them; the tests hand them over): the files an install adopts
// (`src/sources/prebuilt.ts`) and the platform's entry in `catalogue.json`.
//
// The import is the plugin's own (`Ingest`), run on the in-memory host the tests use. Every platform
// is built in one host, so ids are chosen across platforms as an install chooses them.
import { createHash } from "node:crypto";
import { inflateRawSync } from "node:zlib";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { zipDirectory } from "../src/testing/digest.ts";
import { IndexStore, type StoredGame } from "../src/sources/store.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { INGEST_FORMAT, Ingest } from "../src/sources/ingest.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { signaturesIn } from "../src/sources/hasheous.ts";
import { hasheousIdDumps } from "./hasheous-ids.ts";
import { idsByGame, type IdMember } from "./hasheous-match.ts";
import { JUDGED_PLATFORMS, nonGames } from "./catalogue-non-games.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { unshadowedIgdb } from "../src/intake/items.ts";
import { metadataFileName, metadataFileText, numericId, type GameMetadata, type OpenVgdbGame } from "../src/sources/catalogue-metadata.ts";
import { DB_URL } from "./launchbox-xml.ts";
import { LaunchBoxSource } from "./catalogue-launchbox.ts";
import { VGDB_URL, readOpenVgdb } from "./catalogue-openvgdb.ts";
import { franchiseUrl, franchisesOf } from "./catalogue-franchises.ts";
import { IgdbGames, type IgdbDescribed, type IgdbKeys } from "./catalogue-igdb.ts";
import { RaGameLists } from "./catalogue-retroachievements.ts";
import { patchedKey, prebuiltRaPatchesName, raPatchRecipes, type RaPatch, type RaPatchFile } from "../src/sources/rapatches.ts";
import { prebuiltRomhackingName, rhdnRecipes, type RhdnFile, type RhdnPatch } from "../src/sources/romhacking.ts";
import { retroAchievementsId } from "../src/sources/platforms.ts";
import { originalTitle, type ReleaseKind } from "../src/sources/release-kinds.ts";
import { squashedTitle } from "../src/sources/titles.ts";
import { collectionTitle, collectionYear } from "../src/sources/item-files.ts";
import { systemFor } from "../src/sources/artwork.ts";
import { Matcher, boxArtFor, listingUrl, parseTree } from "./box-art.ts";
import {
  PREBUILT_VERSION,
  prebuiltBlobName,
  prebuiltIndexName,
  prebuiltMetaName,
  type PrebuiltEntry,
  type PrebuiltIndex,
  type PrebuiltPlatform,
} from "../src/sources/prebuilt.ts";

/** A file of the build: its name under the release, and its bytes. */
export type BuiltFiles = Record<string, Uint8Array>;

export class CatalogueBuild {
  /** The sources by URL, as the build downloaded them; a platform's are read when it is built. */
  readonly network: Record<string, { bytes: Uint8Array }> = {};
  readonly host: MemoryHost;
  readonly store: IndexStore;
  readonly index: PrebuiltIndex;
  /** How many of each platform's games each source described, by source: what the build logs. */
  readonly described: Record<string, Record<string, number>> = {};
  private readonly ingest: Ingest;
  /** LaunchBox's database, read once: handed over ({@link useLaunchBox}) or found in {@link network}. */
  private launchbox: LaunchBoxSource | null = null;
  /** OpenVGDB's year and genre by CRC-32, read once: handed over ({@link useOpenVgdb}) or found in {@link network}. */
  private openvgdb: Map<string, OpenVgdbGame> | null = null;
  /** IGDB's games endpoint, with the project's keys ({@link useIgdb}); null skips the stage. */
  private igdb: IgdbGames | null = null;
  /** RetroAchievements' game lists, with a web API key ({@link useRetroAchievements}); null skips the stage. */
  private ra: RaGameLists | null = null;
  /** Whether En-ROMs' DATs were downloaded with the owner's archive.org keys ({@link useArchiveAccount}). */
  private archiveAccount = false;
  /** RetroAchievements' patches by platform, and the RAPatches commit read ({@link useRaPatches}). */
  private raPatches: { commit: string; patches: Readonly<Record<string, readonly RaPatch[]>> } | null = null;
  /** The files of the platform being built that are not games though nothing marks them so (`catalogue-non-games.ts`). */
  private judged: ReadonlyMap<string, ReleaseKind> = new Map();
  /** Romhacking.net's results by platform, and the archive read ({@link useRomhacking}). */
  private romhacking: { zip: string; zipSha1: string; patches: Readonly<Record<string, readonly RhdnPatch[]>> } | null = null;

  constructor(builtAt = new Date().toISOString(), options: { readBytes?: number } = {}) {
    this.host = new MemoryHost({ network: this.network, ...(options.readBytes === undefined ? {} : { readBytes: options.readBytes }) });
    this.store = new IndexStore(this.host.kv, this.host);
    this.ingest = new Ingest({
      blobs: new BlobStore(this.host, LIBRARY_KEY),
      store: this.store,
      kv: this.host.kv,
      archiveAccount: () => Promise.resolve(this.archiveAccount),
      // A built platform is adopted as it is: one short of its translations would stay short.
      enRomsRequired: true,
      raPatches: (slug) => this.raPatches?.patches[slug] ?? [],
      romhacking: (slug) => this.romhacking?.patches[slug] ?? [],
      judgedKinds: () => this.judged,
    });
    this.index = { version: PREBUILT_VERSION, ingestFormat: INGEST_FORMAT, builtAt, platforms: {} };
  }

  /** Read LaunchBox's `Metadata.zip` once, for every platform built after it. */
  useLaunchBox(zip: Uint8Array): void {
    this.launchbox = LaunchBoxSource.fromArchive(zip);
  }

  /** Read OpenVGDB's release ZIP once, for every platform built after it. */
  async useOpenVgdb(zip: Uint8Array): Promise<void> {
    this.openvgdb = await readOpenVgdb(zip);
  }

  /** Fetch RetroAchievements' achievement counts with this key for every platform built after it; without, the stage is skipped. */
  useRetroAchievements(key: string, fetchFn: typeof fetch = fetch): void {
    this.ra = new RaGameLists(key, fetchFn);
  }

  /** Read En-ROMs' DATs (`enroms.ts`), downloaded signed into {@link network}; without, platforms are built without them. */
  useArchiveAccount(): void {
    this.archiveAccount = true;
  }

  /**
   * List RetroAchievements' patched games (`rapatches.ts`, ADR-0101) for every platform built after it,
   * from a scan of RAPatches at `commit`; each such platform also gets `<slug>.rapatches.json`.
   */
  useRaPatches(commit: string, patches: Readonly<Record<string, readonly RaPatch[]>>): void {
    this.raPatches = { commit, patches };
  }

  /**
   * List Romhacking.net's patched games (`romhacking.ts`, ADR-0105) for every platform built after it,
   * from the scan's results of the archive `zip` (archive.org's SHA-1 `zipSha1`); each such platform also
   * gets `<slug>.romhacking.json`.
   */
  useRomhacking(zip: string, zipSha1: string, patches: Readonly<Record<string, readonly RhdnPatch[]>>): void {
    this.romhacking = { zip, zipSha1, patches };
  }

  /** Fetch IGDB's game fields with these keys for every platform built after it; without, the stage is skipped. */
  useIgdb(keys: IgdbKeys, fetchFn: typeof fetch = fetch): void {
    this.igdb = new IgdbGames(keys, fetchFn);
  }

  /**
   * Build one platform from the sources in {@link network}: its index, meta and metadata file, its
   * entry recorded in {@link index}. Throws when the import fails.
   */
  async platform(slug: string): Promise<BuiltFiles> {
    try {
      return await this.build(slug);
    } finally {
      // What only an install's next import reads: the dump's kept read and the dump itself.
      for (const key of this.host.kv.list("ingest:v1:read:") as string[]) {
        for (const match of String(this.host.kv.get(key)).matchAll(/blob:[0-9a-f]{64}/g)) this.host.cache.delete(match[0]);
        this.host.kv.delete(key);
      }
    }
  }

  private async build(slug: string): Promise<BuiltFiles> {
    this.judged = JUDGED_PLATFORMS.has(slug) ? nonGames(this.ownMembers(slug), (titles) => this.launchBoxTitles(slug, titles)) : new Map();
    if (this.judged.size > 0) console.log(`${slug}: ${this.judged.size} files judged not to be games`);
    const step = await this.ingest.platform(slug);
    if (step.state !== "ingested") throw new Error(`${step.state}${step.detail ? `: ${step.detail}` : ""}`);
    const meta = await this.store.platform(slug);
    if (meta === null || meta.blob === undefined) throw new Error("no index was written");
    const blob = this.host.cache.open(meta.blob.ref) as Uint8Array;
    const sha256 = sha256Of(blob);
    if (meta.blob.ref !== `blob:${sha256}`) throw new Error(`the blob's ref ${meta.blob.ref} is not its SHA-256`);
    const file: PrebuiltPlatform = { meta, ids: IndexStore.idText(await this.store.ids(slug)) };

    // How to make each patched game the platform lists, published beside its index.
    const stored = await this.store.games(slug, 0, meta.games);
    const recipes = this.raPatches === null ? [] : raPatchRecipes(this.raPatches.patches[slug] ?? [], stored);
    const rhdn = this.romhacking === null ? [] : rhdnRecipes(this.romhacking.patches[slug] ?? [], stored);
    const { games, aliases, franchises } = await this.metadata(slug, meta.games);
    // A patched game is RetroAchievements' game its hash is linked to: the card lists its achievements.
    const raGames = new Map(recipes.map((recipe) => [patchedKey(recipe.crc32, recipe.size), recipe.game]));
    for (const game of stored) {
      const part = game.parts[0];
      const raGame = part === undefined || part.size === null ? undefined : raGames.get(patchedKey(part.crc32, part.size));
      if (raGame === undefined) continue;
      const known = games.get(game.id);
      games.set(game.id, { ...known, ids: { ...known?.ids, RetroAchievements: String(raGame) } });
    }
    const metadata = new TextEncoder().encode(metadataFileText({}, games, { aliases, franchises }));
    const entry: PrebuiltEntry = {
      sha256,
      bytes: blob.length,
      games: meta.games,
      records: meta.records,
      metadata: { sha256: sha256Of(metadata), bytes: metadata.length, games: games.size },
    };
    const patchFile: BuiltFiles = {};
    if (recipes.length > 0) {
      const text = new TextEncoder().encode(JSON.stringify({ commit: this.raPatches!.commit, patches: recipes } satisfies RaPatchFile));
      patchFile[prebuiltRaPatchesName(slug)] = text;
      entry.rapatches = { sha256: sha256Of(text), bytes: text.length, files: recipes.length };
    }
    if (rhdn.length > 0) {
      const text = new TextEncoder().encode(JSON.stringify({ zip: this.romhacking!.zip, zipSha1: this.romhacking!.zipSha1, patches: rhdn } satisfies RhdnFile));
      patchFile[prebuiltRomhackingName(slug)] = text;
      entry.romhacking = { sha256: sha256Of(text), bytes: text.length, files: rhdn.length };
    }
    this.index.platforms[slug] = entry;
    return {
      [prebuiltBlobName(slug)]: blob,
      [prebuiltMetaName(slug)]: new TextEncoder().encode(JSON.stringify(file)),
      [metadataFileName(slug)]: metadata,
      ...patchFile,
    };
  }

  /** `catalogue.json`, naming every platform built so far. */
  indexFile(): BuiltFiles {
    return { [prebuiltIndexName()]: new TextEncoder().encode(JSON.stringify(this.index)) };
  }

  /** Each game's metadata, by game id, from the platform's sources, and its search aliases. */
  private async metadata(
    slug: string,
    count: number,
  ): Promise<{ games: Map<number, GameMetadata>; aliases: string[]; franchises: Record<string, number[]> }> {
    const games = new Map<number, GameMetadata>();
    const stored = await this.store.games(slug, 0, count);
    this.boxArt(slug, stored, games);
    this.hasheousIds(slug, stored, games);
    const described: Record<string, number> = { Hasheous: [...games.values()].filter((game) => game.ids !== undefined).length };
    const launchbox = this.launchBox()?.match(slug, stored) ?? { games: new Map(), aliases: [] };
    for (const [id, record] of launchbox.games) games.set(id, { ...games.get(id), launchbox: record });
    described.LaunchBox = launchbox.games.size;
    described.OpenVGDB = await this.openVgdbFacts(stored, games);
    const igdb = await this.igdbFacts(slug, stored, games);
    if (igdb !== null) described.IGDB = igdb.size;
    const achievements = await this.raFacts(slug, stored, games);
    if (achievements !== null) described.RetroAchievements = achievements;
    const franchises = await this.franchises(slug, stored, igdb ?? new Map(), games);
    described.franchises = new Set(Object.values(franchises).flat()).size;
    described.translations = borrowFromOriginals(stored, games, franchises);
    this.described[slug] = described;
    return { games, aliases: launchbox.aliases, franchises };
  }

  private launchBox(): LaunchBoxSource | null {
    if (this.launchbox === null && this.network[DB_URL] !== undefined) this.useLaunchBox(this.network[DB_URL].bytes);
    return this.launchbox;
  }

  /** Which of these titles LaunchBox has a game of the platform for. */
  private launchBoxTitles(slug: string, titles: readonly string[]): Set<string> {
    const found = this.launchBox()?.match(slug, titles.map((title, id) => ({ id, title }))).games;
    return new Set(titles.filter((_, id) => found?.has(id)));
  }

  /** The members of the platform's own Hasheous dump; none for a platform with another source. */
  private ownMembers(slug: string): Iterable<unknown> {
    const dump = this.ownDump(slug);
    return dump === undefined ? [] : hasheousMembers(dump);
  }

  private ownDump(slug: string): Uint8Array | undefined {
    const platform = PINNED_PLATFORMS.find((candidate) => candidate.slug === slug);
    return platform?.authority === "hasheous" && platform.format === "zip" ? this.network[platform.url!]?.bytes : undefined;
  }

  /** Each game's OpenVGDB year and genre, by its first part's CRC-32; how many games it described. */
  private async openVgdbFacts(stored: readonly StoredGame[], games: Map<number, GameMetadata>): Promise<number> {
    if (this.openvgdb === null && this.network[VGDB_URL] !== undefined) await this.useOpenVgdb(this.network[VGDB_URL].bytes);
    if (this.openvgdb === null) return 0;
    let described = 0;
    for (const game of stored) {
      const found = this.openvgdb.get((game.parts[0]?.crc32 ?? "").toLowerCase());
      if (found === undefined) continue;
      games.set(game.id, { ...games.get(game.id), openvgdb: found });
      described += 1;
    }
    return described;
  }

  /**
   * Each game's achievement count at RetroAchievements, by the id Hasheous linked; how many games have
   * one, or null when the stage is skipped (no key, or a platform RetroAchievements has no console for).
   * A refusal builds the platform without counts, logged.
   */
  private async raFacts(slug: string, stored: readonly StoredGame[], games: Map<number, GameMetadata>): Promise<number | null> {
    const consoleId = retroAchievementsId(slug);
    if (this.ra === null || consoleId === null) return null;
    let counts;
    try {
      counts = await this.ra.counts(consoleId);
    } catch (caught) {
      console.log(`${slug}: built without RetroAchievements (${caught instanceof Error ? caught.message : String(caught)})`);
      return 0;
    }
    let found = 0;
    for (const game of stored) {
      const raId = numericId(games.get(game.id), "RetroAchievements");
      const count = raId === null ? undefined : counts.get(raId);
      if (count === undefined) continue;
      games.set(game.id, { ...games.get(game.id), retroachievements: count });
      found += 1;
    }
    return found;
  }

  /**
   * IGDB's record of each game Hasheous linked to an IGDB id, by game id; null when the stage is
   * skipped (no keys). A refusal builds the platform without IGDB, logged, and answers an empty map.
   */
  private async igdbFacts(slug: string, stored: readonly StoredGame[], games: Map<number, GameMetadata>): Promise<Map<number, IgdbDescribed> | null> {
    if (this.igdb === null) return null;
    const byIgdb = new Map<number, number[]>();
    for (const game of stored) {
      const igdbId = numericId(games.get(game.id), "IGDB");
      if (igdbId !== null) byIgdb.set(igdbId, [...(byIgdb.get(igdbId) ?? []), game.id]);
    }
    const out = new Map<number, IgdbDescribed>();
    if (byIgdb.size === 0) return out;
    let answered: Map<number, IgdbDescribed>;
    try {
      answered = await this.igdb.describe([...byIgdb.keys()]);
    } catch (caught) {
      console.log(`${slug}: built without IGDB (${caught instanceof Error ? caught.message : String(caught)})`);
      return out;
    }
    for (const [igdbId, described] of answered) {
      for (const id of byIgdb.get(igdbId) ?? []) {
        out.set(id, described);
        // Without what OpenVGDB and LaunchBox already answer: no reader would show it (`unshadowedIgdb`).
        const kept = unshadowedIgdb(described.game, games.get(id));
        if (Object.keys(kept).length > 0) games.set(id, { ...games.get(id), igdb: kept });
      }
    }
    return out;
  }

  /**
   * The platform's series: its libretro franchise list's (downloaded with its sources) and IGDB's
   * franchises together, a series both name merged under the first spelling, in any case. Each game
   * in a series gets the series' names as its `franchises`.
   */
  private async franchises(
    slug: string,
    stored: readonly StoredGame[],
    igdb: ReadonlyMap<number, IgdbDescribed>,
    games: Map<number, GameMetadata>,
  ): Promise<Record<string, number[]>> {
    const url = franchiseUrl(slug);
    const list = url === null ? undefined : this.network[url]?.bytes;
    let series: Record<string, number[]> = {};
    if (list !== undefined) {
      const ids = await this.store.ids(slug);
      series = await franchisesOf(new TextDecoder().decode(list), (crc) => this.store.gameIdOfCrc32(slug, crc, ids));
    }
    const named = new Map(Object.keys(series).map((name) => [name.toLowerCase(), name]));
    for (const game of stored) {
      for (const franchise of igdb.get(game.id)?.franchises ?? []) {
        const name = named.get(franchise.toLowerCase()) ?? franchise;
        named.set(name.toLowerCase(), name);
        const members = (series[name] ??= []);
        if (!members.includes(game.id)) members.push(game.id);
      }
    }
    for (const [name, members] of Object.entries(series)) {
      for (const id of members) {
        const entry = games.get(id) ?? {};
        games.set(id, { ...entry, franchises: [...(entry.franchises ?? []), name] });
      }
    }
    return series;
  }

  /**
   * Each game's box-art file, matched against the platform's libretro thumbnail listing
   * (`listingUrl`, downloaded with its sources). A platform with no listing has no covers.
   */
  private boxArt(slug: string, stored: readonly StoredGame[], games: Map<number, GameMetadata>): void {
    const system = systemFor(slug);
    const listing = system === null ? undefined : this.network[listingUrl(system)]?.bytes;
    if (listing === undefined) return;
    const matcher = new Matcher(parseTree(new TextDecoder().decode(listing)).files);
    for (const game of stored) {
      const art = boxArtFor(slug, game, matcher);
      if (art !== null) games.set(game.id, { ...games.get(game.id), art });
    }
  }

  /** Each game's ids at other databases, from the members of the platform's Hasheous dump. */
  private hasheousIds(slug: string, stored: readonly StoredGame[], games: Map<number, GameMetadata>): void {
    const platform = PINNED_PLATFORMS.find((candidate) => candidate.slug === slug);
    const dumps = [this.ownDump(slug), ...hasheousIdDumps(slug).map((url) => this.network[url]?.bytes)].filter((bytes): bytes is Uint8Array => bytes !== undefined);
    if (dumps.length === 0) return;
    const held = new Set(stored.flatMap((game) => game.parts.flatMap((part) => [part.sha1, ...(part.altSha1 ?? [])])).map((sha1) => sha1.toLowerCase()));
    held.delete("");
    // **A collection's games by title and year** (`item-files.ts`, DOS), where no member holds their
    // ZIP's SHA-1: Hasheous's DOS dump holds 3 of the Total DOS Collection's (measured 2026-12-18).
    const collection = platform?.format === "files";
    const byTitle = new Map<string, Array<{ ids: Record<string, string>; years: Set<number> }>>();
    const members: IdMember[] = [];
    for (const member of (function* () { for (const dump of dumps) yield* hasheousMembers(dump); })()) {
      const ids = matchedIds(member);
      if (Object.keys(ids).length === 0) continue;
      const sha1s = new Set(signaturesIn(member).map((signature) => signature.sha1.toLowerCase()).filter((sha1) => held.has(sha1)));
      const name = (member as { Name?: unknown }).Name;
      if (sha1s.size > 0) members.push({ name: typeof name === "string" ? name : "", ids, sha1s });
      if (collection) for (const [key, years] of memberTitles(member)) byTitle.set(key, [...(byTitle.get(key) ?? []), { ids, years }]);
    }
    for (const [id, ids] of idsByGame(stored, members)) games.set(id, { ...games.get(id), ids });
    if (!collection) return;
    for (const game of stored) {
      if (games.get(game.id)?.ids !== undefined) continue;
      // One member of that title, and the year the game's name gives among the member's: a member files
      // every name its signatures carry, and `Cribbage` is a dozen games.
      const year = collectionYear(game.title);
      const members = byTitle.get(titleMatchKey(collectionTitle(game.title)));
      if (year === null || members?.length !== 1 || !members[0]!.years.has(year)) continue;
      games.set(game.id, { ...games.get(game.id), ids: members[0]!.ids });
    }
  }
}

/** A title as {@link memberTitles} and a collection game compare it: letters and digits, no leading or trailing article. */
export function titleMatchKey(title: string): string {
  return title.toLowerCase().replace(/,\s*the$/, "").replace(/^the\s+/, "").replace(/[^0-9a-z]/g, "");
}

/**
 * Each title a Hasheous member's signatures name (`SignatureDataObjects[].Name`), keyed by
 * {@link titleMatchKey} of its {@link collectionTitle}, with the years they give.
 */
export function memberTitles(member: unknown): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  const objects = (member as { SignatureDataObjects?: unknown } | null)?.SignatureDataObjects;
  if (!Array.isArray(objects)) return out;
  for (const object of objects as Array<Record<string, unknown>>) {
    const name = typeof object?.Name === "string" ? object.Name : "";
    const key = titleMatchKey(collectionTitle(name));
    if (key === "") continue;
    const years = out.get(key) ?? new Set<number>();
    const year = Number(String(object?.Year ?? "").slice(0, 4));
    if (Number.isInteger(year) && year > 1900) years.add(year);
    out.set(key, years);
  }
  return out;
}

function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/** Every JSON member of a Hasheous dump, parsed; a member that is not JSON is skipped. */
function* hasheousMembers(zip: Uint8Array): Generator<unknown> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  for (const record of zipDirectory(zip)) {
    if (!record.name.toLowerCase().endsWith(".json")) continue;
    const start = record.localOffset + 30 + view.getUint16(record.localOffset + 26, true) + view.getUint16(record.localOffset + 28, true);
    const stored = zip.subarray(start, start + record.compressedSize);
    try {
      const bytes = record.method === 0 ? stored : record.method === 8 ? inflateRawSync(stored) : null;
      if (bytes !== null) yield JSON.parse(new TextDecoder().decode(bytes)) as unknown;
    } catch {
      // An unreadable member is one the import skips too.
    }
  }
}

/**
 * The ids a Hasheous member's `Metadata[]` says it matched, by source: `{"Source":"IGDB","Id":"7746",
 * "Status":"Mapped"}`. `Status` is `Mapped` or `NotMapped` in a real dump (the 64DD dump, read
 * 2026-12-12); a manual match is `Mapped` with `MatchMethod` `ManualByAdmin`. Only `Mapped` is kept.
 */
export function matchedIds(member: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const metadata = (member as { Metadata?: unknown } | null)?.Metadata;
  if (!Array.isArray(metadata)) return out;
  for (const item of metadata as Array<Record<string, unknown>>) {
    const source = typeof item?.Source === "string" ? item.Source.trim() : "";
    const id = typeof item?.Id === "string" || typeof item?.Id === "number" ? String(item.Id).trim() : "";
    const status = typeof item?.Status === "string" ? item.Status : "";
    if (source === "" || id === "" || status !== "Mapped") continue;
    if (out[source] === undefined) out[source] = id;
  }
  return out;
}

/**
 * Give each fan translation what its original game's metadata has and its own lacks (cover, description,
 * genres, year, series), keeping its own name, files and checksums. A patched file shares no checksum with
 * its original, and LaunchBox's titles carry no translation tag, so nothing else describes it. The original
 * is the platform's plain game titled as the translation is without its tags (`originalTitle`), in any
 * case, or failing that the one whose title squashes the same (`squashedTitle`): GoodTools writes `Mother
 * (J)` and TOSEC `Mother (1989)(Nintendo)(JP)` where No-Intro writes `Mother (Japan)`. A translation whose
 * original is missing, or names two games, is left as it is. RetroAchievements' id and count are not
 * borrowed: the patched file earns none of the original's achievements. Answers how many translations
 * borrowed.
 */
function borrowFromOriginals(stored: readonly StoredGame[], games: Map<number, GameMetadata>, franchises: Record<string, number[]>): number {
  const exact = new Map<string, number[]>();
  const squashed = new Map<string, number[]>();
  const add = (index: Map<string, number[]>, key: string, id: number) => index.set(key, [...(index.get(key) ?? []), id]);
  for (const game of stored) {
    if (game.kind !== undefined) continue;
    add(exact, game.title.trim().toLowerCase(), game.id);
    add(squashed, squashedTitle(game.title), game.id);
  }
  let borrowed = 0;
  for (const game of stored) {
    if (game.kind !== "translation") continue;
    const original = originalTitle(game.title);
    if (original === null) continue;
    const matched = exact.get(original.toLowerCase()) ?? squashed.get(squashedTitle(original));
    const from = matched?.length === 1 ? games.get(matched[0]!) : undefined;
    if (from === undefined) continue;
    const { retroachievements: _achievements, ids, ...rest } = from;
    const { RetroAchievements: _ra, ...otherIds } = ids ?? {};
    const own = games.get(game.id) ?? {};
    games.set(game.id, { ...rest, ...(Object.keys(otherIds).length > 0 ? { ids: otherIds } : {}), ...own });
    if (own.franchises === undefined) for (const name of from.franchises ?? []) franchises[name]?.push(game.id);
    borrowed += 1;
  }
  return borrowed;
}
