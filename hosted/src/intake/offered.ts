// What the source plugin (`editions/sources.ts`) offers of one file another plugin asks for.
//
// The library names a file by its catalogue checksums. The answer is where a copy is: a torrent the owner's
// debrid serves, or an address Ether reads by range. Nothing is downloaded here, so every copy has to open where it
// is; a file with no such copy is got by a job (`editions/prepared.ts`). Ether checks each copy's bytes against the
// library's checksums, so a wrong dump is refused there and never served.

import type { Host } from "../host.ts";
import { appendAll } from "../guest-limits.ts";
import { LIBRARY_KEY } from "../library.ts";
import { UNPACKED_IN_TIME_BYTES } from "../limits.ts";
import { archiveUrl, CollectionIndexer, indexedArchive, isZip, itemFileUrl, nameScore, wantedKeys, type SetArchive } from "../providers/collections.ts";
import { packZipMember } from "../providers/packs.ts";
import { BlobStore } from "../sources/blob.ts";
import { baseOf } from "../sources/names.ts";
import { beyondAccount } from "../sources/restricted.ts";
import type { PlayableSource } from "../sources/verify.ts";
import { play } from "./play.ts";
import { providerOptions } from "./provider-options.ts";
import type { Part } from "./resolve.ts";

/** One file asked for, as the library's catalogue describes it. */
export interface Ask {
  platform: string;
  title: string;
  part: Part;
  /**
   * The names of every file of the game, when only the file itself will do, not an archive of it: the library copies
   * it out as one of several, or the copies that open where they are did not turn out to be the file.
   */
  set?: string[];
}

/** A copy at an address: `path` is what Ether lists, an archive's member as `Game.zip/Game.sfc` or `Game.zip/*`. */
export interface Copy {
  path: string;
  url: string;
  size?: number;
  /** Matched by its name in a trusted set: its bytes are not known to be the catalogue's. */
  byName?: boolean;
}

/** A file in a torrent the owner's debrid serves; `path` as a {@link Copy}'s, under the torrent. */
export interface TorrentFile {
  infoHash: string;
  path: string;
  byName?: boolean;
}

/** Whether nothing but its name says that a source is the file. */
const byNameOnly = (source: PlayableSource): { byName?: true } => ((source.sha1s?.length ?? 0) + (source.crc32s?.length ?? 0) === 0 ? { byName: true } : {});

/** Copies offered of one file: Ether tries them in turn. */
const MAX_COPIES = 3;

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

function copyOf(source: PlayableSource, name: string): Copy | null {
  const size = { ...(source.size === undefined ? {} : { size: source.size }), ...byNameOnly(source) };
  const [volume, ...more] = source.container?.volumes ?? [];
  if (volume?.url !== undefined && more.length === 0) return { path: inside(baseOf(decodeURIComponent(volume.url)), source.container!.member), url: volume.url, ...size };
  return source.url === undefined ? null : { path: name, url: source.url, ...size };
}

/** The archives the platform's index names for the game, best name first, and a ZIP before a 7z of the same name. */
async function namedArchives(host: Host, blobs: BlobStore, { platform, title, part }: Ask): Promise<Array<Pick<SetArchive, "identifier" | "name" | "size">>> {
  const indexer = new CollectionIndexer(host.kv, { blobs });
  const names = [title, part.rom].filter(Boolean);
  const found = new Map<string, SetArchive>();
  for (const key of new Set([...wantedKeys("", part.rom), ...wantedKeys(title, part.rom)])) {
    for (const archive of await indexer.candidates(platform, key, blobs)) found.set(archiveUrl(archive), archive);
  }
  const ranked = [...found.values()]
    .map((archive) => ({ archive, score: nameScore(names, archive.name), zip: Number(isZip(archive.name)) }))
    .sort((a, b) => b.score - a.score || b.zip - a.zip || a.archive.size - b.archive.size);
  // Only the names that fit best: another region's archive of the game is another dump.
  const best = ranked.filter((each) => each.score === ranked[0]!.score).map((each) => each.archive);
  if (best.length > 0) return best;
  const loose = await indexedArchive(host, platform, title, part.rom, () => true, true, part.kind ?? null, part.sets ?? []);
  return loose === null || loose === "out-of-time" ? [] : [loose];
}

/** Archives holding the file that Ether can read where they are, the ones that prove it by checksum first. */
async function archivedCopies(host: Host, ask: Ask): Promise<Copy[]> {
  const { platform, part } = ask;
  if ((part.size ?? 0) > UNPACKED_IN_TIME_BYTES) return [];
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const size = part.size === null ? {} : { size: part.size };
  const copies: Copy[] = [];
  const add = async (identifier: string, name: string, member: string | undefined): Promise<void> => {
    if (copies.length < MAX_COPIES && !(await beyondAccount(host, identifier))) copies.push({ path: inside(baseOf(name), member), url: itemFileUrl(identifier, name), ...size });
  };
  if (part.crc32 && part.size) {
    for (const entry of await new CollectionIndexer(host.kv, { blobs }).lookupPackedAll(platform, part.crc32, part.size, blobs, async () => true)) {
      const pack = packZipMember(entry.name);
      if (pack !== null) await add(entry.identifier, pack.zip, pack.member);
    }
  }
  for (const { identifier, name } of await namedArchives(host, blobs, ask)) {
    // A game's ZIP inside another is unpacked by the server on each request: it opens too slowly to play.
    if (packZipMember(name) !== null) continue;
    if (/\.(zip|7z)$/i.test(name)) await add(identifier, name, undefined);
  }
  return copies;
}

/** Where a set that lists a checksum of the file keeps it as it is. */
export async function looseCopies(host: Host, { platform, part }: Ask): Promise<Copy[]> {
  const { enabled } = await providerOptions(host);
  if (enabled !== undefined && !enabled.includes("archive_org")) return [];
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const indexer = new CollectionIndexer(host.kv, { blobs });
  for (const sha1 of [part.sha1, ...(part.alt ?? [])]) {
    const loose = await indexer.lookupDigest(platform, sha1, blobs);
    if (loose === null || (await beyondAccount(host, loose.identifier))) continue;
    return [{ path: baseOf(part.rom), url: itemFileUrl(loose.identifier, loose.name), size: loose.size }];
  }
  return [];
}

/** What there is of one file: the copies that open where they are, and whether a job may get one that doesn't. */
export interface Offered {
  torrents: TorrentFile[];
  copies: Copy[];
  preparable: boolean;
}

/** Every copy of one file that opens where it is, and whether to have a job look for another. */
export async function offered(host: Host, ask: Ask, deadlineAt: number): Promise<Offered> {
  const { platform, title, part } = ask;
  if (ask.set !== undefined) return { torrents: [], copies: ask.set.length > 1 ? await looseCopies(host, ask) : [], preparable: true };
  const answer = await play(withoutIndexers(host), { hints: { platformSlug: platform, parts: [part], partCount: 1, files: [part] }, title }, deadlineAt);
  // An archive is unpacked while the device waits, so a large file has to be there as it is.
  const small = (part.size ?? 0) <= UNPACKED_IN_TIME_BYTES;
  const opens = answer.sources.filter((source) => small || source.container === undefined);
  // Most patched games exist only once a job applies the patch: a copy named like one is most likely its base.
  const patched = part.kind === "hack" || part.kind === "translation";
  const torrents = patched ? [] : opens.flatMap((source) => {
    const { release, container } = source;
    if (release?.infoHash === undefined || release.file === undefined) return [];
    return [{ infoHash: release.infoHash, path: container === undefined ? release.file : inside(release.file, container.member), ...byNameOnly(source) }];
  });
  const copies = opens.flatMap((source) => copyOf(source, baseOf(part.rom)) ?? []);
  // An arcade game is a ZIP itself, and an archive of its name is that file: not one to look inside.
  if (!patched && !isZip(part.rom)) appendAll(copies, await archivedCopies(host, ask));
  if (torrents.length + copies.length === 0) appendAll(copies, await looseCopies(host, ask));
  const seen = new Set<string>();
  const distinct = copies.filter(({ url }) => !seen.has(url) && seen.add(url)).slice(0, MAX_COPIES);
  // What a play would wait for, or has only in an archive too large to unpack in time; and a store's package, which its
  // job looks up in the store's own list.
  const preparable = torrents.length + distinct.length === 0 && (answer.kind === "pending" || answer.sources.length > 0 || /\.pkg$/i.test(part.rom));
  return { torrents, copies: distinct, preparable };
}
