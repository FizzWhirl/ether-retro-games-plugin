// Pins En-ROMs' disc files (`src/sources/enroms-disc-files.ts`, ADR-0091): for each disc platform's
// DAT, where in the collection each game's file is and its own checksums.
//
//   node scripts/enroms-disc-files.ts <slug>...        (IA_ACCESS and IA_SECRET set; never printed)
//
// **Why a pinned table.** An En-ROMs disc DAT names a CHD by the SHA-1 its header holds (`<disk sha1>`),
// which no file has, gives no size, and does not say which file of the collection holds it (a folder
// of per-game ZIPs, loose CHDs, or a `Discs/` folder in the collection ZIP). The catalogue needs the
// file's own size and checksums to list, lay out and verify it like any other. So this reads the
// collection once, by range, downloading no file whole: archive.org's file list for loose files (their
// size, CRC-32 and SHA-1, and a CHD's header by range), and each ZIP's directory (a member's size and
// CRC-32), then a CHD member's local header and the first bytes of its data, inflated when deflated,
// for its CHD header. A CHD is pinned only when its header's SHA-1 is the DAT's, a `<rom>` only when its
// checksums are. A CHD in a ZIP is pinned with no SHA-1 of its own (""): hashing one needs the whole
// file (PlayStation alone is 45 GB), and nothing asks for it, since a member of an archive is checked by
// its CRC-32 and size.
//
// The table is rewritten for the slugs given and kept for the rest. A collection update is a reviewed
// change to it, like the dated DATs it pins.

import { readFileSync, writeFileSync } from "node:fs";
import { constants, inflateRawSync } from "node:zlib";

import { parseDat, type DatRecord } from "../src/sources/dat.ts";
import { ENROMS_COLLECTIONS, ENROMS_ITEM, enRomsDatUrl, enRomsDiscGames, enRomsFileUrl, type EnRomsCollection } from "../src/sources/enroms.ts";
import type { EnRomsDiscFile } from "../src/sources/enroms-disc-files.ts";
import { centralDirectoryOf, directoryEntries, entryNames } from "../src/sources/ranged-zip.ts";
import { archiveOrgKeys, type ArchiveOrgKeys } from "./catalogue-enroms.ts";

const OUT = new URL("../src/sources/enroms-disc-files.ts", import.meta.url);
const PARALLEL = 12;

const keys = archiveOrgKeys(process.env);
if (keys === null) throw new Error("IA_ACCESS and IA_SECRET must both be set");

const isArchiveOrg = (url: string): boolean => {
  const host = new URL(url).hostname;
  return host === "archive.org" || host.endsWith(".archive.org");
};

/** A signed request, the login kept across archive.org's own redirects. */
async function signed(url: string, auth: ArchiveOrgKeys, headers: Record<string, string> = {}): Promise<Response> {
  let at = url;
  for (let hop = 0; hop < 10; hop += 1) {
    const response = await fetch(at, { headers: { ...headers, ...(isArchiveOrg(at) ? { Authorization: `LOW ${auth.access}:${auth.secret}` } : {}) }, redirect: "manual" });
    const location = response.headers.get("location");
    if (response.status >= 300 && response.status < 400 && location !== null) {
      at = new URL(location, at).toString();
      continue;
    }
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    return response;
  }
  throw new Error(`${url}: too many redirects`);
}

async function bytesOf(url: string, headers: Record<string, string> = {}): Promise<Uint8Array> {
  return new Uint8Array(await (await signed(url, keys!, headers)).arrayBuffer());
}

/** Retried, since one dropped connection in hundreds of requests should not end a run. */
async function retried<T>(label: string, work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await work();
    } catch (caught) {
      if (attempt >= 4) throw caught;
      console.log(`  retry ${attempt} ${label}: ${caught instanceof Error ? caught.message : String(caught)}`);
      await new Promise((done) => setTimeout(done, 3000 * attempt));
    }
  }
}

/** A ZIP's one `.dat`, inflated. */
function onlyDat(zip: Uint8Array): string {
  const entries = directoryEntries(zip.subarray(centralDirectoryOf(zip.subarray(Math.max(0, zip.length - 131072))).offset));
  const entry = entries.find((each) => entryNames(each).some((name) => /\.dat$/i.test(name)));
  if (entry === undefined) throw new Error("no .dat in the DAT's ZIP");
  const view = new DataView(zip.buffer, zip.byteOffset);
  const start = entry.localOffset + 30 + view.getUint16(entry.localOffset + 26, true) + view.getUint16(entry.localOffset + 28, true);
  const data = zip.subarray(start, start + entry.compressedSize);
  return new TextDecoder().decode(entry.method === 0 ? data : inflateRawSync(data));
}

/** Where a member's data is in its ZIP, from the directory. */
interface MemberAt {
  zip: string;
  localOffset: number;
  method: number;
  compressedSize: number;
}

/** Where a file of a collection is, and what archive.org or its ZIP's directory says of it. */
interface Held {
  at: string;
  size: number;
  crc32: string;
  /** archive.org's SHA-1 for a loose file; null for a member of a ZIP. */
  sha1: string | null;
  member?: MemberAt;
}

/** A remote ZIP's directory, by range. */
async function zipDirectory(url: string): Promise<Array<{ name: string; size: number; crc32: string; member: MemberAt }>> {
  const response = await signed(url, keys!, { Range: "bytes=-131072" });
  const total = Number(/\/(\d+)\s*$/.exec(response.headers.get("content-range") ?? "")?.[1]);
  const tail = new Uint8Array(await response.arrayBuffer());
  const where = centralDirectoryOf(tail);
  const tailStart = total - tail.length;
  const directory =
    where.offset >= tailStart
      ? tail.subarray(where.offset - tailStart, where.offset - tailStart + where.size)
      : await bytesOf(url, { Range: `bytes=${where.offset}-${where.offset + where.size - 1}` });
  return directoryEntries(directory).map((entry) => ({
    name: entryNames(entry)[0]!,
    size: entry.size,
    crc32: entry.crc32.toString(16).padStart(8, "0"),
    member: { zip: url, localOffset: entry.localOffset, method: entry.method, compressedSize: entry.compressedSize },
  }));
}

/** The first bytes of a ZIP member's data, by range: its local header, then its data's start, inflated when deflated. */
async function memberHead(at: MemberAt): Promise<Uint8Array> {
  const local = await bytesOf(at.zip, { Range: `bytes=${at.localOffset}-${at.localOffset + 29}` });
  const view = new DataView(local.buffer, local.byteOffset);
  const start = at.localOffset + 30 + view.getUint16(26, true) + view.getUint16(28, true);
  const end = start + Math.min(at.compressedSize, 65536) - 1;
  const data = await bytesOf(at.zip, { Range: `bytes=${start}-${end}` });
  if (at.method === 0) return data.subarray(0, 124);
  if (at.method !== 8) throw new Error(`compression method ${at.method}`);
  return new Uint8Array(inflateRawSync(data, { finishFlush: constants.Z_SYNC_FLUSH })).subarray(0, 124);
}

/** The SHA-1 a CHD version 5 header holds for its contents (offset 84), or "" when it is not one. */
function chdSha1(head: Uint8Array): string {
  if (head.length < 104 || new TextDecoder().decode(head.subarray(0, 8)) !== "MComprHD") return "";
  if (new DataView(head.buffer, head.byteOffset).getUint32(12) !== 5) return "";
  return Buffer.from(head.subarray(84, 104)).toString("hex");
}

/** The compressors a CHD version 5 header names, for the log. */
function codecs(head: Uint8Array): string {
  const tags: string[] = [];
  for (let at = 16; at < 32; at += 4) {
    const tag = new TextDecoder().decode(head.subarray(at, at + 4));
    if (/^[a-z0-9]{4}$/.test(tag)) tags.push(tag);
  }
  return tags.join(",");
}

async function pool<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: PARALLEL }, async () => {
    while (next < items.length) await work(items[next++]!);
  }));
}

interface ItemFile {
  name: string;
  size?: string;
  crc32?: string;
  sha1?: string;
}

const metadata = JSON.parse(new TextDecoder().decode(await bytesOf(`https://archive.org/metadata/${ENROMS_ITEM}`))) as { files: ItemFile[] };

async function pin(entry: EnRomsCollection): Promise<EnRomsDiscFile[]> {
  const records: DatRecord[] = [];
  await parseDat([onlyDat(await bytesOf(enRomsDatUrl(entry)))], { disks: true, onRecord: (record) => records.push(record) });
  // The files a game is, as the import reads them (`enRomsDiscGames`): a disk's CHD, or a `<rom>` of a
  // form the platform plays or the collection's add-ons, outside the docs. A game that also needs files
  // of other forms (a 3DS translation shipped as `.arc` patches beside its `.cia`) is not pinned.
  const wanted = enRomsDiscGames(entry, records);

  // Where each file is: a loose file of the item, or a member of a ZIP in the collection. A name may be
  // in more than one ZIP (Saturn's Castle of Illusion is), so every copy is kept and tried in a fixed
  // order: the ZIPs are listed in parallel, and keeping whichever answered first pinned a different copy
  // from run to run, or refused the file.
  const prefix = `${ENROMS_ITEM}/${entry.collection}/`;
  const held = new Map<string, Held[]>();
  const hold = (name: string, copy: Held) => held.set(name, [...(held.get(name) ?? []), copy]);
  if (entry.collection.toLowerCase().endsWith(".zip")) {
    for (const member of await zipDirectory(enRomsFileUrl(entry, ""))) {
      hold(member.name.slice(member.name.lastIndexOf("/") + 1), { at: member.name, size: member.size, crc32: member.crc32, sha1: null, member: member.member });
    }
  } else {
    const zips: Array<{ at: string }> = [];
    for (const file of metadata.files) {
      if (!file.name.startsWith(prefix)) continue;
      const at = file.name.slice(prefix.length);
      const base = at.slice(at.lastIndexOf("/") + 1);
      if (base.startsWith("_")) continue;
      if (/\.zip$/i.test(at)) zips.push({ at });
      else hold(base, { at, size: Number(file.size), crc32: (file.crc32 ?? "").toLowerCase(), sha1: (file.sha1 ?? "").toLowerCase() });
    }
    await pool(zips, async ({ at }) => {
      for (const member of await retried(at, () => zipDirectory(enRomsFileUrl(entry, at)))) {
        hold(member.name, { at: `${at}/${member.name}`, size: member.size, crc32: member.crc32, sha1: null, member: member.member });
      }
    });
  }
  // A loose file first, then the ZIPs by path.
  for (const copies of held.values()) {
    copies.sort((a, b) => Number(a.member !== undefined) - Number(b.member !== undefined) || (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));
  }

  const seen = new Map<string, number>();
  /** The record pinned to this copy, or why the copy is not the record's file. */
  async function check(record: DatRecord, found: Held): Promise<EnRomsDiscFile | string> {
    const { size, crc32 } = found;
    let sha1 = found.sha1;
    let head: Uint8Array | null = null;
    if (sha1 === null && record.chdSha1 === undefined) {
      // A `<rom>` in a ZIP: the DAT's SHA-1 is the file's, so the directory's CRC-32 and size must agree
      // with the DAT's, and the download is checked by that SHA-1.
      if (record.crc32 !== crc32 || (record.size !== null && record.size !== size)) {
        return `${found.at}: its ZIP says ${size} bytes, CRC-32 ${crc32}; the DAT ${record.size}, ${record.crc32}`;
      }
      sha1 = record.sha1;
    } else if (sha1 === null) {
      // A CHD in a ZIP: its header read by range, its size and CRC-32 the directory's, no SHA-1 of its own.
      try {
        head = await retried(found.at, () => memberHead(found.member!));
      } catch (caught) {
        return `${found.at}: its header could not be read (${caught instanceof Error ? caught.message : String(caught)})`;
      }
      sha1 = "";
    } else if (record.chdSha1 !== undefined) {
      head = await retried(found.at, () => bytesOf(enRomsFileUrl(entry, found.at), { Range: "bytes=0-123" }));
    }
    if (record.chdSha1 !== undefined) {
      const inHeader = chdSha1(head!);
      if (inHeader !== record.chdSha1) return `${found.at}: its header's SHA-1 is ${inHeader || "not a CHD's"}, the DAT's ${record.chdSha1}`;
      const tags = codecs(head!);
      seen.set(tags, (seen.get(tags) ?? 0) + 1);
    } else if (record.sha1 !== "" && record.sha1 !== sha1) {
      return `${found.at}: SHA-1 ${sha1}, the DAT's ${record.sha1}`;
    }
    return { name: record.romName, at: found.at === record.romName ? "" : found.at, size, crc32, sha1, ...(record.chdSha1 !== undefined ? { chd: record.chdSha1 } : {}) };
  }

  const pinned: EnRomsDiscFile[] = [];
  const missing: string[] = [];
  const refused: string[] = [];
  await pool(wanted, async (record) => {
    const copies = held.get(record.romName) ?? [];
    if (copies.length === 0) {
      missing.push(record.romName);
      return;
    }
    const reasons: string[] = [];
    for (const copy of copies) {
      const result = await check(record, copy);
      if (typeof result === "string") {
        reasons.push(result);
        continue;
      }
      pinned.push(result);
      console.log(`  ${pinned.length}/${wanted.length} ${record.romName}`);
      return;
    }
    refused.push(`${record.romName}: ${reasons.join("; ")}`);
  });
  console.log(`${entry.slug} (${entry.dat}): ${pinned.length} of ${wanted.length} pinned; codecs ${JSON.stringify(Object.fromEntries(seen))}`);
  for (const line of missing) console.log(`  not in the collection: ${line}`);
  for (const line of refused) console.log(`  refused: ${line}`);
  return pinned.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

const MARKER = "export const ENROMS_DISC_FILES: Readonly<Record<string, readonly EnRomsDiscFile[]>> = {";

/** The table as the file holds it now: another run may have written it since this one started. */
function written(): Record<string, EnRomsDiscFile[]> {
  const table: Record<string, EnRomsDiscFile[]> = {};
  let dat: string | null = null;
  for (const line of readFileSync(OUT, "utf8").slice(readFileSync(OUT, "utf8").indexOf(MARKER)).split("\n").slice(1)) {
    const opened = /^ {2}(".*"): \[$/.exec(line);
    if (opened !== null) table[(dat = JSON.parse(opened[1]!) as string)] = [];
    else if (dat !== null && line.startsWith("    {")) table[dat]!.push(JSON.parse(line.trim().replace(/,$/, "")) as EnRomsDiscFile);
  }
  return table;
}

const slugs = process.argv.slice(2);
const pinned: Record<string, EnRomsDiscFile[]> = {};
for (const entry of ENROMS_COLLECTIONS) {
  if (!slugs.includes(entry.slug) || entry.layout === "zipped") continue;
  pinned[entry.dat] = await pin(entry);
}
const table = { ...written(), ...pinned };
const lines = Object.keys(table)
  .sort()
  .map((dat) => `  ${JSON.stringify(dat)}: [\n${table[dat]!.map((file) => `    ${JSON.stringify(file)},`).join("\n")}\n  ],`);
const source = readFileSync(OUT, "utf8");
writeFileSync(OUT, `${source.slice(0, source.indexOf(MARKER) + MARKER.length)}\n${lines.join("\n")}\n};\n`);
console.log(`wrote ${Object.keys(pinned).join(", ")} into ${OUT.pathname}`);
