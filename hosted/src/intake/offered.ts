// What the source plugin (`editions/sources.ts`) offers of one file another plugin asks for.
//
// The library names a file by its catalogue checksums. The answer is where a copy is: a torrent the owner's debrid
// serves, or where the Internet Archive keeps it, which the library then gets and checks itself with the owner's
// account. Nothing is downloaded here; a file neither has is got by a job (`editions/prepared.ts`).

import type { Host } from "../host.ts";
import { appendAll } from "../guest-limits.ts";
import { LIBRARY_KEY } from "../library.ts";
import { UNPACKED_IN_TIME_BYTES } from "../limits.ts";
import type { Place } from "../editions/stock.ts";
import { archiveUrl, CollectionIndexer, indexedArchive, isZip, nameScore, wantedKeys, type SetArchive } from "../providers/collections.ts";
import { EnRomsProvider } from "../providers/enroms.ts";
import { packZipMember } from "../providers/packs.ts";
import { PicowesomeProvider } from "../providers/picowesome.ts";
import { loadProviders } from "../providers/registry.ts";
import { BlobStore } from "../sources/blob.ts";
import { beyondAccount, restrictedItems } from "../sources/restricted.ts";
import { trustedSets } from "../sources/trusted.ts";
import type { PlayableSource } from "../sources/verify.ts";
import { mayBePatched } from "./patched.ts";
import { play } from "./play.ts";
import { providerOptions } from "./provider-options.ts";
import type { Part } from "./resolve.ts";
import { sha1sOf } from "./source-plugins.ts";

/** One file asked for, as the library's catalogue describes it. */
export interface Ask {
  platform: string;
  title: string;
  part: Part;
  /**
   * The names of every file of the game, when only the file itself will do, not a torrent of it: the library copies
   * it out as one of several, or the copies it was offered did not turn out to be the file.
   */
  set?: string[];
}

/** A file in a torrent the owner's debrid serves: `path` is what Ether lists, an archive's member as `Game.zip/Game.sfc` or `Game.zip/*`. */
export interface TorrentFile {
  infoHash: string;
  path: string;
  /** Matched by its name in a trusted set: its bytes are not known to be the catalogue's. */
  byName?: boolean;
}

/** Whether nothing but its name says that a source is the file. */
const byNameOnly = (source: PlayableSource): { byName?: true } => ((source.sha1s?.length ?? 0) + (source.crc32s?.length ?? 0) === 0 ? { byName: true } : {});

/** The game's archives named for one file: the library tries them in turn. */
const MAX_ARCHIVES = 3;

const inside = (archive: string, member: string | undefined): string => `${archive}/${member ?? "*"}`;

/** The host as this plugin's own resolve sees it: the library that asks has already searched the owner's indexers. */
export function withoutIndexers(host: Host): Host {
  const { sources } = host;
  if (sources === undefined) return host;
  return {
    ...host,
    sources: { resolve: (query) => (query.kind === "indexer_search" || query.kind === "indexers" ? { candidates: [], indexers: [] } : sources.resolve(query)) },
  };
}

/** The archives the platform's index names for the game: the one the full plugin would open, then the others whose names fit as well. */
async function namedArchives(host: Host, blobs: BlobStore, { platform, title, part, set = [] }: Ask): Promise<Array<Pick<SetArchive, "identifier" | "name" | "size">>> {
  const chosen = await indexedArchive(host, platform, title, part.rom, () => true, set.length > 1, part.kind ?? null, part.sets ?? []);
  if (chosen === null || chosen === "out-of-time") return [];
  // A copy named like a patched game is most likely the game it was made from.
  if (part.kind === "hack" || part.kind === "translation") return [chosen];
  const indexer = new CollectionIndexer(host.kv, { blobs });
  const names = [title, part.rom].filter(Boolean);
  const found = new Map<string, SetArchive>();
  for (const key of new Set([...wantedKeys("", part.rom), ...wantedKeys(title, part.rom)])) {
    for (const archive of await indexer.candidates(platform, key, blobs)) found.set(archiveUrl(archive), archive);
  }
  const score = nameScore(names, chosen.name);
  const others = [...found.values()]
    .filter((archive) => archiveUrl(archive) !== chosen.url && nameScore(names, archive.name) >= score)
    .sort((a, b) => Number(isZip(b.name)) - Number(isZip(a.name)) || a.size - b.size);
  return [chosen, ...others];
}

const DOWNLOADS = "https://archive.org/download/";

/** Where the collections kept outside the indexes (fan translations, PICO-8 carts) have the file. */
async function collected(host: Host, { platform, title, part }: Ask): Promise<Place[]> {
  const found: Place[] = [];
  const add = (how: Place["how"], url: string, size: number | null, member?: string): void => {
    if (!url.startsWith(DOWNLOADS) || url.includes("#")) return;
    const [identifier = "", ...path] = url.slice(DOWNLOADS.length).split("/").map(decodeURIComponent);
    found.push({ how, identifier, name: [...path, ...(member === undefined ? [] : [member])].join("/"), size: size ?? 0 });
  };
  for (const provider of loadProviders(host, await providerOptions(host)).providers) {
    if (provider instanceof PicowesomeProvider) {
      for (const { url, size } of await provider.candidates(title, part.rom)) add("f", url, size);
    } else if (provider instanceof EnRomsProvider && provider.holds(platform, part)) {
      const loose = await provider.verified(title, part);
      if (loose !== null) add("f", loose.url, loose.size);
      for (const { url, size, zipMember } of await provider.wrappers(title, { wanted: part.rom, platformSlug: platform })) {
        if (zipMember === undefined) add("a", url, size);
        else add("m", zipMember.zip, size, zipMember.member);
      }
    }
  }
  return found;
}

/** Where the Internet Archive keeps the file, but for what nobody here has the account for: what proves it by checksum first. */
export async function placesOf(host: Host, ask: Ask): Promise<Place[]> {
  const { platform, part } = ask;
  const { enabled } = await providerOptions(host);
  if (enabled !== undefined && !enabled.includes("archive_org")) return [];
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const indexer = new CollectionIndexer(host.kv, { blobs });
  const found: Place[] = [];
  for (const [nth, sha1] of sha1sOf(part).entries()) {
    const loose = await indexer.lookupDigest(platform, sha1, blobs);
    if (loose !== null) found.push({ how: "f", identifier: loose.identifier, name: loose.name, size: loose.size, ...(nth === 0 ? {} : { nth }) });
  }
  if (part.crc32 && part.size) {
    const members = await indexer.lookupPackedAll(platform, part.crc32, part.size, blobs, async () => true);
    for (const { identifier, name, size } of members.filter((entry) => packZipMember(entry.name) !== null).slice(0, MAX_ARCHIVES)) found.push({ how: "m", identifier, name, size });
  }
  const named = await collected(host, ask).catch((caught: unknown) => {
    console.log(`[places] ${part.rom}: ${String((caught as { message?: unknown })?.message ?? caught).slice(0, 200)}`);
    return [];
  });
  appendAll(found, named);
  // An arcade game is a ZIP itself, and an archive of its name is that file: not one to look inside.
  if (!isZip(part.rom) && !named.some(({ how }) => how === "a")) {
    const trusted = await trustedSets(host, platform);
    for (const { identifier, name, size } of (await namedArchives(host, blobs, ask)).slice(0, MAX_ARCHIVES)) found.push({ how: trusted.has(identifier) ? "t" : "a", identifier, name, size });
  }
  const open: Place[] = [];
  const restricted = await restrictedItems(host.kv);
  for (const place of found) if (!(await beyondAccount(host, place.identifier))) open.push(restricted.has(place.identifier) ? { ...place, closed: true } : place);
  return open;
}

/** What there is of one file, and whether a job may get what is nowhere as it is. */
export interface Offered {
  torrents: TorrentFile[];
  places: Place[];
  preparable: boolean;
}

export async function offered(host: Host, ask: Ask, deadlineAt: number): Promise<Offered> {
  const { platform, title, part } = ask;
  const places = await placesOf(host, ask);
  // The job patches it, and only then looks in an archive named like it, as the full plugin's does. Trying that archive
  // first took the library 15 s a game, for a copy that was not the file.
  if (mayBePatched(platform, part)) return { torrents: [], places: places.filter(({ how }) => how === "f" || how === "m"), preparable: true };
  if (ask.set !== undefined) return { torrents: [], places, preparable: true };
  const answer = await play(withoutIndexers(host), { hints: { platformSlug: platform, parts: [part], partCount: 1, files: [part] }, title }, deadlineAt);
  // An archive is unpacked while the device waits, so a large file has to be there as it is.
  const small = (part.size ?? 0) <= UNPACKED_IN_TIME_BYTES;
  // Most patched games exist only once a job applies the patch: a copy named like one is most likely its base.
  const patched = part.kind === "hack" || part.kind === "translation";
  const torrents = patched ? [] : answer.sources.flatMap((source) => {
    const { release, container } = source;
    if (release?.infoHash === undefined || release.file === undefined || (container !== undefined && !small)) return [];
    return [{ infoHash: release.infoHash, path: container === undefined ? release.file : inside(release.file, container.member), ...byNameOnly(source) }];
  });
  // What a play would wait for or has in no torrent, what no place turns out to hold, and a store's package, which the
  // job looks up in the store's own list.
  const preparable = places.length > 0 || (torrents.length === 0 && (answer.kind === "pending" || answer.sources.length > 0 || /\.pkg$/i.test(part.rom)));
  return { torrents, places, preparable };
}
