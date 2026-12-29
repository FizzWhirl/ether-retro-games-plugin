// What the source plugin (`editions/sources.ts`) offers of one file another plugin asks for.
//
// The library names a file by its catalogue checksums. The answer is where a copy is: a torrent the owner's
// debrid serves, or an address Ether reads by range. Nothing is downloaded here, so every copy has to open where it
// is; Ether checks its bytes against the library's checksums, so a wrong dump is refused there and never served.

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
import type { Part } from "./resolve.ts";

/** One file asked for, as the library's catalogue describes it. */
export interface Ask {
  platform: string;
  title: string;
  part: Part;
}

/** A copy at an address: `path` is what Ether lists, an archive's member as `Game.zip/Game.sfc` or `Game.zip/*`. */
export interface Copy {
  path: string;
  url: string;
  size?: number;
}

/** A file in a torrent the owner's debrid serves; `path` as a {@link Copy}'s, under the torrent. */
export interface TorrentFile {
  infoHash: string;
  path: string;
}

/** Copies offered of one file: Ether tries them in turn. */
const MAX_COPIES = 3;

const inside = (archive: string, member: string | undefined): string => `${archive}/${member ?? "*"}`;

/** The host as this plugin's own resolve sees it: the library that asks has already searched the owner's indexers. */
function withoutIndexers(host: Host): Host {
  const { sources } = host;
  if (sources === undefined) return host;
  return {
    ...host,
    sources: { resolve: (query) => (query.kind === "indexer_search" || query.kind === "indexers" ? { candidates: [], indexers: [] } : sources.resolve(query)) },
  };
}

function copyOf(source: PlayableSource, name: string): Copy | null {
  const size = source.size === undefined ? {} : { size: source.size };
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

/** Every copy of one file that opens where it is. */
export async function offered(host: Host, ask: Ask, deadlineAt: number): Promise<{ torrents: TorrentFile[]; copies: Copy[] }> {
  const { platform, title, part } = ask;
  // A PlayStation Store game is no use without its licence file, which is written by a job and cannot be offered.
  if (/\.pkg$/i.test(part.rom)) return { torrents: [], copies: [] };
  const answer = await play(withoutIndexers(host), { hints: { platformSlug: platform, parts: [part], partCount: 1, files: [part] }, title }, deadlineAt);
  // An archive is unpacked while the device waits, so a large file has to be there as it is.
  const small = (part.size ?? 0) <= UNPACKED_IN_TIME_BYTES;
  const opens = answer.sources.filter((source) => small || source.container === undefined);
  // Most patched games exist only once a job applies the patch: a copy named like one is most likely its base.
  const patched = part.kind === "hack" || part.kind === "translation";
  const torrents = patched ? [] : opens.flatMap(({ release, container }) => {
    if (release?.infoHash === undefined || release.file === undefined) return [];
    return [{ infoHash: release.infoHash, path: container === undefined ? release.file : inside(release.file, container.member) }];
  });
  const copies = opens.flatMap((source) => copyOf(source, baseOf(part.rom)) ?? []);
  if (!patched) appendAll(copies, await archivedCopies(host, ask));
  const seen = new Set<string>();
  return { torrents, copies: copies.filter(({ url }) => !seen.has(url) && seen.add(url)).slice(0, MAX_COPIES) };
}
