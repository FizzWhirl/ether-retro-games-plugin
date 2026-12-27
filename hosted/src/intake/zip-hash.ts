// A ZIP save's `content_hash`, as RomM and both clients work it out.
//
// A save that is a folder (PSP, 3DS, Switch) is uploaded as a ZIP, and zipping the same folder twice gives
// different bytes. So RomM hashes what is inside (`zip_archive_hash`, `assets_handler.py`): each file's MD5,
// a line `name:md5` for each in name order, and the MD5 of those lines. Grout (`ComputeCompositeZipHash`)
// and Argosy (`calculateZipHash`) hash their folder the same way and compare it with the server's, so a
// plain MD5 of the ZIP never matched and an unchanged save looked changed.
//
// Ether hashes the large files: `archive.extract` streams one into the cache and answers its MD5
// (`docs/upstream/contract.md`), and the copy is deleted at once. That took 75 ms a file on a live Ether
// whatever its size, 15 s for 200 (2026-12-25), so small ones are read in one call and hashed here.

import type { Host, StagedFile } from "../host.ts";
import { toBytes, utf8Encode } from "../sources/bytes.ts";
import { intoTemporary, normaliseRef, readResultBytes } from "../sources/blob.ts";
import { md5Hex } from "./md5.ts";

/** The most files hashed: each may be a cache write, inside the upload's own request. */
export const MAX_HASHED_MEMBERS = 256;

/** The most unpacked bytes hashed, since they pass through the library cache on the way. */
export const MAX_HASHED_BYTES = 256 * 1024 * 1024;

/** A file up to this is hashed here, which takes less time than Ether's cache write. */
const SMALL_BYTES = 32 * 1024;

/** The most hashed here in all: half of what one read may hold on the smallest grant (`readBytes`, 8 MiB). */
const SMALL_TOTAL_BYTES = 4 * 1024 * 1024;

/** MD5 of no bytes. */
const EMPTY_MD5 = "d41d8cd98f00b204e9800998ecf8427e";

/**
 * RomM's hash of an uploaded ZIP, or null when the upload is not one: its first bytes are no ZIP entry,
 * which leaves out an emulator state with an archive after its own data, as RomM does. Null too when
 * Ether cannot read it or it is past the limits here; its own MD5 is then the hash.
 */
export async function zipHash(host: Host, staged: StagedFile): Promise<string | null> {
  try {
    if (staged.size < 22) return null;
    const head = toBytes(await host.cache.read(staged.ref, { offset: 0, length: 4 }));
    if (head[0] !== 0x50 || head[1] !== 0x4b || head[2] !== 3 || head[3] !== 4) return null;
    const files = (await host.archive.list(staged.ref)).filter((member) => !member.name.endsWith("/"));
    if (files.length > MAX_HASHED_MEMBERS || files.reduce((sum, member) => sum + member.size, 0) > MAX_HASHED_BYTES) return null;
    const small = await smallMd5s(host, staged.ref, files);
    const lines: Uint8Array[] = [];
    for (const member of files) lines.push(utf8Encode(`${member.name}:${small.get(member.index) ?? (await memberMd5(host, staged.ref, member))}`));
    // By UTF-8 bytes, the order of Python's and Go's sort; JavaScript's differs past U+FFFF.
    return md5Hex(joined(lines.sort(byBytes)));
  } catch (caught) {
    console.log(`[saves] an uploaded ZIP is hashed whole: ${caught instanceof Error ? caught.message.slice(0, 160) : String(caught)}`);
    return null;
  }
}

/** The MD5s of the files small enough to hash here, by member index. */
async function smallMd5s(host: Host, ref: string, files: ReadonlyArray<{ index: number; size: number }>): Promise<Map<number, string>> {
  const reads: Array<{ member: number; offset: number; length: number }> = [];
  let total = 0;
  for (const { index, size } of files) {
    if (size === 0 || size > SMALL_BYTES || total + size > SMALL_TOTAL_BYTES) continue;
    reads.push({ member: index, offset: 0, length: size });
    total += size;
  }
  const out = new Map<number, string>();
  if (reads.length === 0) return out;
  for (const read of await host.archive.read(ref, reads)) {
    const bytes = readResultBytes(read);
    if (bytes.length !== reads[read.index]!.length) throw new Error(`member ${read.member} answered ${bytes.length} bytes of ${reads[read.index]!.length}`);
    out.set(read.member, md5Hex(bytes));
  }
  return out;
}

async function memberMd5(host: Host, ref: string, member: { index: number; size: number }): Promise<string> {
  if (member.size === 0) return EMPTY_MD5;
  const file = await intoTemporary(async (libraryKey) => await host.archive.extract(ref, member.index, { libraryKey, name: "save-member" }));
  await Promise.resolve(host.cache.delete(normaliseRef(file.ref))).catch(() => undefined);
  return file.md5;
}

/** Order two lines by the name before the `:md5` they end in. */
function byBytes(a: Uint8Array, b: Uint8Array): number {
  const [aEnd, bEnd] = [a.length - 33, b.length - 33];
  for (let at = 0; at < Math.min(aEnd, bEnd); at += 1) if (a[at] !== b[at]) return a[at]! - b[at]!;
  return aEnd - bEnd;
}

function joined(lines: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(Math.max(0, lines.reduce((sum, line) => sum + line.length + 1, -1)));
  let at = 0;
  for (const line of lines) {
    if (at > 0) out[at++] = 10;
    out.set(line, at);
    at += line.length;
  }
  return out;
}
