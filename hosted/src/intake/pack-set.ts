// A set's files that sit in one pack, read together (ADR-0111).
//
// A set is prepared one file per job call, and a file in a pack cost 7 to 20 s that way: the pack's
// directory read by the guest to name the member, then again by the host to fetch it. Here every small
// file of the set a pack holds is found in one read of the directory and fetched in one go, before the
// file-by-file loop. Each is still checked against the catalogue's digests before it is remembered, and
// one that is missing, too large or fails its check is left to that loop, which decides as it always did.

import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { CollectionIndexer, itemFileUrl } from "../providers/collections.ts";
import { packZipMember } from "../providers/packs.ts";
import { BlobStore } from "../sources/blob.ts";
import { rangedMembersTogether } from "../sources/ranged-zip.ts";
import { restrictedItems } from "../sources/restricted.ts";
import { verifyInArchive } from "../sources/verify.ts";
import { EARLY_PACK_MAX_BYTES, badPackMembers, packOrigin } from "./early-pack.ts";
import { checkVerified, fromUrl, proofKey, rememberVerified, type Part } from "./resolve.ts";

/** The most of a set read together, unpacked: past it a call would run long and the loop takes the rest. */
const TOGETHER_SET_BYTES = 32 * 1024 * 1024;

interface Held {
  part: Part & { size: number };
  /** The member's origin, for the label. */
  origin: string;
}

/** Fetch and verify the set's files that packs hold together; how many were. Never throws: the loop follows. */
export async function preparePackSet(host: Host, platformSlug: string, files: readonly Part[]): Promise<number> {
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const indexer = new CollectionIndexer(host.kv, { blobs });
  const restricted = await restrictedItems(host.kv);
  const byZip = new Map<string, Held[]>();
  let bytes = 0;
  for (const part of files) {
    if (proofKey(part) === "" || part.crc32.trim() === "" || part.size === null || !(part.size > 0) || part.size > EARLY_PACK_MAX_BYTES) continue;
    if ((await checkVerified(host, proofKey(part))).blob !== null) continue;
    if (bytes + part.size > TOGETHER_SET_BYTES) break;
    bytes += part.size;
    const bad = await badPackMembers(host.kv, proofKey(part));
    for (const entry of await indexer.lookupPackedAll(platformSlug, part.crc32, part.size, blobs)) {
      const pack = packZipMember(entry.name);
      if (pack === null || bad.has(packOrigin(entry)) || restricted.has(entry.identifier)) continue;
      const url = itemFileUrl(entry.identifier, pack.zip);
      byZip.set(url, [...(byZip.get(url) ?? []), { part: { ...part, size: part.size }, origin: packOrigin(entry) }]);
    }
  }
  const done = new Set<string>();
  // The pack holding most of the set first, so one directory answers as much of it as it can.
  for (const [url, held] of [...byZip].sort(([, a], [, b]) => b.length - a.length)) {
    const wanted = held.filter(({ part }) => !done.has(proofKey(part)));
    // One file costs the loop no more than it would here.
    if (wanted.length < 2) continue;
    try {
      const zips = await rangedMembersTogether(host, url, wanted.map(({ part }) => ({ rom: part.rom, crc32: part.crc32, size: part.size })));
      for (const [at, zip] of zips.entries()) {
        const { part, origin } = wanted[at]!;
        if (zip === null || done.has(proofKey(part))) continue;
        const verdict = await verifyInArchive(blobs, part, `${url}#${encodeURIComponent(part.rom)}`, {
          name: part.rom,
          member: part.rom,
          label: origin,
          fetch: async () => ({ blob: await blobs.putTemporary(`${part.rom}.zip`, zip), size: zip.length }),
        });
        if (!verdict.ok) {
          console.log(`[pack-set] ${origin}: ${verdict.reason}`);
          continue;
        }
        await rememberVerified(host.kv, proofKey(part), { blob: verdict.blob, size: verdict.size, at: new Date().toISOString(), ...fromUrl(url) });
        done.add(proofKey(part));
      }
    } catch (caught) {
      console.log(`[pack-set] ${url}: ${caught instanceof Error ? caught.message : String(caught)}`);
    }
  }
  return done.size;
}
