// One member of a remote ZIP, read by HTTP range: for a member archive.org's extractor will not serve,
// and for one small file of a large ZIP.
//
// **Why.** archive.org serves a member of a ZIP alone at `/download/<id>/<zip>/<member>`, but its
// extractor answers 503 for a member whose stored name is not UTF-8, under every spelling (measured
// 2026-12-17 on En-ROMs: `%E9`, `%C3%A9` and `%82` for the "é" of "Rod Mérida"), and for every member
// of a TOSEC pack whose folder has a doubled space (ADR-0041). And a file of an indexed set's ZIP is
// otherwise checked by downloading the whole archive: a disc's 108-byte `.cue` cost its 216.7 MB ZIP.
// The ZIP itself answers ranged requests (206), so the member is found the way an unzipper finds it:
// the end of the central directory from the file's tail, the directory, the entry by its stored name
// decoded as CP437 or Latin-1 (or by its CRC-32 and size), then the entry's compressed bytes.
//
// **The host takes the member out** (ether#1618, since Ether v0.4.2-beta.7): `http.fetchToCache` with
// `member` reads only its bytes, on six connections, decompresses and checks it, whatever its size. The
// host finds the member by its exact stored name, which a JSON string spells only when the name's
// bytes are UTF-8: so the guest still reads the directory (to find the stored spelling, or the member
// with the catalogue's CRC-32 and size), and a member whose name is not UTF-8 (CP437 or Latin-1, as
// En-ROMs' "Rod Mérida") is read by the guest instead: its compressed bytes are written into a one-entry
// ZIP of the plugin's own (a UTF-8 name, the directory's CRC-32 and sizes), and `archive.extract` takes
// the member out of it. Those bytes pass through guest memory once, so such a member over
// {@link RANGED_MEMBER_MAX_BYTES} is refused.

import type { Host, HostFetchResponse } from "../host.ts";
import { withArchiveAccount } from "./archive-account.ts";
import type { BlobStore } from "./blob.ts";
import { base64Decode, utf8Decode, utf8Encode } from "./bytes.ts";

/**
 * The largest compressed member the guest reads itself (one whose stored name is not UTF-8). Its bytes
 * are held in guest memory while the one-entry ZIP is written, so this stays well under a guest's heap;
 * a cartridge game's ZIP is a few MiB.
 */
export const RANGED_MEMBER_MAX_BYTES = 32 * 1024 * 1024;

/** One request's bytes: under `http.fetch`'s 10 MiB answer (`MaxFetchBodyBytes`). */
const RANGE_CHUNK_BYTES = 8 * 1024 * 1024;

/** The tail read for the end of the central directory: its record, a comment of up to 64 KiB, and ZIP64's. */
const TAIL_BYTES = 128 * 1024;

const RANGE_TIMEOUT_MS = 60_000;

const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const UTF8_FLAG = 0x800;
const MAX32 = 0xffffffff;
/** The compression methods Ether opens (`ZIPMethodSupported`, `internal/archive/zip.go`): stored, deflate and zstd. */
const ZIP_METHODS: ReadonlySet<number> = new Set([0, 8, 93]);

/** One entry of a ZIP's central directory. */
export interface ZipDirectoryEntry {
  /** The stored name's bytes, as written. */
  name: Uint8Array;
  /** The name is UTF-8 (general purpose flag bit 11). */
  utf8: boolean;
  method: number;
  crc32: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

/** A 64-bit little-endian value; a ZIP's are far below 2^53. */
function uint64(view: DataView, at: number): number {
  return view.getUint32(at, true) + view.getUint32(at + 4, true) * 2 ** 32;
}

function viewOf(bytes: Uint8Array): DataView {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** The last offset of a 4-byte little-endian signature in `bytes`, or -1. */
function lastSignature(bytes: Uint8Array, signature: number): number {
  const view = viewOf(bytes);
  for (let at = bytes.length - 4; at >= 0; at -= 1) if (view.getUint32(at, true) === signature) return at;
  return -1;
}

/** Where the central directory is, from the ZIP's last bytes (`tail`), ZIP64 included. */
export function centralDirectoryOf(tail: Uint8Array): { offset: number; size: number } {
  const at = lastSignature(tail, EOCD_SIG);
  if (at < 0 || at + 22 > tail.length) throw new Error("no end of central directory in the ZIP's last bytes");
  const view = viewOf(tail);
  let size = view.getUint32(at + 12, true);
  let offset = view.getUint32(at + 16, true);
  if (size === MAX32 || offset === MAX32 || view.getUint16(at + 10, true) === 0xffff) {
    const zip64 = lastSignature(tail.subarray(0, at), ZIP64_EOCD_SIG);
    if (zip64 < 0 || zip64 + 56 > at) throw new Error("a ZIP64 end of central directory is not in the ZIP's last bytes");
    size = uint64(view, zip64 + 40);
    offset = uint64(view, zip64 + 48);
  }
  return { offset, size };
}

/** The entries of a central directory, read whole. */
export function directoryEntries(directory: Uint8Array): ZipDirectoryEntry[] {
  const view = viewOf(directory);
  const out: ZipDirectoryEntry[] = [];
  let at = 0;
  while (at + 46 <= directory.length && view.getUint32(at, true) === CENTRAL_SIG) {
    const nameLength = view.getUint16(at + 28, true);
    const extraLength = view.getUint16(at + 30, true);
    const commentLength = view.getUint16(at + 32, true);
    let compressedSize = view.getUint32(at + 20, true);
    let size = view.getUint32(at + 24, true);
    let localOffset = view.getUint32(at + 42, true);
    // ZIP64's extra field holds, in this order, only the values the fixed fields mark as too large.
    let extra = at + 46 + nameLength;
    const extraEnd = extra + extraLength;
    while (extra + 4 <= extraEnd) {
      const id = view.getUint16(extra, true);
      const length = view.getUint16(extra + 2, true);
      if (id === 1) {
        let field = extra + 4;
        if (size === MAX32) {
          size = uint64(view, field);
          field += 8;
        }
        if (compressedSize === MAX32) {
          compressedSize = uint64(view, field);
          field += 8;
        }
        if (localOffset === MAX32) localOffset = uint64(view, field);
      }
      extra += 4 + length;
    }
    out.push({
      name: directory.slice(at + 46, at + 46 + nameLength),
      utf8: (view.getUint16(at + 8, true) & UTF8_FLAG) !== 0,
      method: view.getUint16(at + 10, true),
      crc32: view.getUint32(at + 16, true),
      compressedSize,
      size,
      localOffset,
    });
    at = extraEnd + commentLength;
  }
  return out;
}

/** CP437's upper half, the ZIP format's default for a name without the UTF-8 flag. */
const CP437_HIGH =
  "ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■ ";

/**
 * The names an entry's stored bytes may spell: UTF-8 when flagged; otherwise CP437, as the format
 * says, Latin-1, which many tools wrote instead, and UTF-8, which some write without the flag.
 */
export function entryNames(entry: ZipDirectoryEntry): string[] {
  if (entry.utf8) return [utf8Decode(entry.name)];
  const cp437 = [...entry.name].map((byte) => (byte < 0x80 ? String.fromCharCode(byte) : CP437_HIGH[byte - 0x80]!)).join("");
  const latin1 = [...entry.name].map((byte) => String.fromCharCode(byte)).join("");
  return [...new Set([cp437, latin1, utf8Decode(entry.name)])];
}

/**
 * The entry's stored name as the host matches it (Go's `zip.File.Name`, the raw bytes), when a JSON
 * string can spell it: its bytes are UTF-8. Null otherwise.
 */
export function hostMemberName(entry: ZipDirectoryEntry): string | null {
  const decoded = utf8Decode(entry.name);
  const again = utf8Encode(decoded);
  return again.length === entry.name.length && again.every((byte, at) => byte === entry.name[at]) ? decoded : null;
}

/**
 * A name with each run of spaces as one: archive.org's listing writes a stored name that way, so a
 * member found through it (a TOSEC pack's, ADR-0041) is matched to the directory's spelling.
 */
function collapsedSpaces(name: string): string {
  return name.replace(/ {2,}/g, " ");
}

/**
 * A one-entry ZIP's headers into `out`: the entry as the directory describes it, at offset 0, under
 * `nameBytes`, its data region (after the local header) `dataLength` bytes for the caller to fill.
 */
function writeOneEntryHeaders(out: Uint8Array, entry: ZipDirectoryEntry, nameBytes: Uint8Array, dataLength: number): void {
  if (dataLength >= MAX32 || entry.size >= MAX32) throw new Error("a member this large is not read by range");
  const view = viewOf(out);
  const local = 0;
  view.setUint32(local, LOCAL_SIG, true);
  view.setUint16(local + 4, 20, true);
  view.setUint16(local + 6, UTF8_FLAG, true);
  view.setUint16(local + 8, entry.method, true);
  view.setUint32(local + 14, entry.crc32, true);
  view.setUint32(local + 18, dataLength, true);
  view.setUint32(local + 22, entry.size, true);
  view.setUint16(local + 26, nameBytes.length, true);
  out.set(nameBytes, local + 30);
  const central = 30 + nameBytes.length + dataLength;
  view.setUint32(central, CENTRAL_SIG, true);
  view.setUint16(central + 4, 20, true);
  view.setUint16(central + 6, 20, true);
  view.setUint16(central + 8, UTF8_FLAG, true);
  view.setUint16(central + 10, entry.method, true);
  view.setUint32(central + 16, entry.crc32, true);
  view.setUint32(central + 20, dataLength, true);
  view.setUint32(central + 24, entry.size, true);
  view.setUint16(central + 28, nameBytes.length, true);
  out.set(nameBytes, central + 46);
  const end = central + 46 + nameBytes.length;
  view.setUint32(end, EOCD_SIG, true);
  view.setUint16(end + 8, 1, true);
  view.setUint16(end + 10, 1, true);
  view.setUint32(end + 12, 46 + nameBytes.length, true);
  view.setUint32(end + 16, central, true);
}

/** A ranged answer's bytes, which Ether sends as text when they happen to be valid UTF-8. */
function bodyOf(response: HostFetchResponse): Uint8Array {
  return response.bodyBase64 !== undefined && response.bodyBase64 !== "" ? base64Decode(response.bodyBase64) : utf8Encode(response.body);
}

/** The value of a response header, whatever its case. */
function headerOf(response: HostFetchResponse, name: string): string {
  const wanted = name.toLowerCase();
  for (const [key, value] of Object.entries(response.headers ?? {})) if (key.toLowerCase() === wanted) return value;
  return "";
}

/** What one range request answered. */
interface RangeRead {
  bytes: Uint8Array;
  /** The file's whole size, from `Content-Range`. */
  total: number;
}

function rangeRead(response: HostFetchResponse, url: string): RangeRead {
  // A 200 would be the whole file: refused rather than held, since it may be gigabytes.
  if (response.status !== 206) throw new Error(`a range of ${url} answered HTTP ${response.status}, not 206`);
  return { bytes: bodyOf(response), total: Number(/\/(\d+)\s*$/.exec(headerOf(response, "Content-Range"))?.[1] ?? Number.NaN) };
}

/** A remote file read by range, signed with the archive.org account where it applies. */
class RangedFile {
  private readonly host: Host;
  readonly url: string;

  constructor(host: Host, url: string) {
    this.host = host;
    this.url = url;
  }

  /** One range (`bytes=<range>`), and the file's whole size from `Content-Range`. */
  async read(range: string): Promise<RangeRead> {
    const response = await withArchiveAccount(
      this.host,
      this.url,
      async (auth) => await this.host.http.fetch({ url: this.url, headers: { ...auth, Range: `bytes=${range}` }, timeoutMs: RANGE_TIMEOUT_MS }),
      (answer) => (answer.status === 401 || answer.status === 403 ? answer.status : null),
    );
    return rangeRead(response, this.url);
  }

  /** `length` bytes from `offset` into `out` at `at`, a chunk per request. */
  async readInto(out: Uint8Array, at: number, offset: number, length: number): Promise<void> {
    for (let done = 0; done < length; ) {
      const take = Math.min(RANGE_CHUNK_BYTES, length - done);
      const { bytes } = await this.read(`${offset + done}-${offset + done + take - 1}`);
      if (bytes.length !== take) throw new Error(`a range of ${this.url} answered ${bytes.length} bytes, not ${take}`);
      out.set(bytes, at + done);
      done += take;
    }
  }
}

/**
 * `length` bytes of a remote file from `offset`, signed with the archive.org account where it applies:
 * a header read before a whole download (an XISO's, `sources/xiso.ts`). Fewer bytes when the file ends sooner.
 */
export async function readRange(host: Host, url: string, offset: number, length: number): Promise<Uint8Array> {
  return (await new RangedFile(host, url).read(`${offset}-${offset + length - 1}`)).bytes;
}

/**
 * The largest directory read. The largest pack of games known has 44,528 members in 7.2 MB; one of a platform's
 * source code has over 100 MB of them, which took a job more than seven minutes and is no pack of games.
 */
const DIRECTORY_MAX_BYTES = 24 * 1024 * 1024;

/** The ZIP's central directory, from its tail and, when the directory starts before it, its own range. */
async function directoryOf(file: RangedFile): Promise<ZipDirectoryEntry[]> {
  return await directoryFrom(file, await file.read(`-${TAIL_BYTES}`));
}

/** {@link directoryOf} with the tail already read. */
async function directoryFrom(file: RangedFile, tail: RangeRead): Promise<ZipDirectoryEntry[]> {
  if (!Number.isFinite(tail.total)) throw new Error(`a range of ${file.url} did not say the file's size`);
  const where = centralDirectoryOf(tail.bytes);
  if (where.size > DIRECTORY_MAX_BYTES) throw new Error(`${file.url} has a directory of ${where.size} bytes, too large to read`);
  const tailStart = tail.total - tail.bytes.length;
  let directory: Uint8Array;
  if (where.offset >= tailStart) {
    directory = tail.bytes.subarray(where.offset - tailStart, where.offset - tailStart + where.size);
  } else {
    directory = new Uint8Array(where.size);
    await file.readInto(directory, 0, where.offset, where.size);
  }
  return directoryEntries(directory);
}

/** Left for the extra fields of a local header, whose length only the header says. */
const EXTRA_BYTES = 1024;

/**
 * The entry's compressed bytes, into `out` at `at`. They start after its local header, whose name and extra lengths may
 * differ from the directory's, so the header is read with what follows it: one request for most members, not two.
 */
async function compressedInto(out: Uint8Array, at: number, file: RangedFile, entry: ZipDirectoryEntry, label: string): Promise<void> {
  const ask = Math.min(RANGE_CHUNK_BYTES, 30 + entry.name.length + EXTRA_BYTES + entry.compressedSize);
  const { bytes } = await file.read(`${entry.localOffset}-${entry.localOffset + ask - 1}`);
  if (bytes.length < 30 || viewOf(bytes).getUint32(0, true) !== LOCAL_SIG) throw new Error(`${label}: no local header where the directory says`);
  const start = 30 + viewOf(bytes).getUint16(26, true) + viewOf(bytes).getUint16(28, true);
  const held = bytes.subarray(start, start + entry.compressedSize);
  out.set(held, at);
  await file.readInto(out, at + held.length, entry.localOffset + start + held.length, entry.compressedSize - held.length);
}

/** The entry's compressed bytes, read by range into a one-entry ZIP of its own under `inner`. */
async function oneEntryZip(file: RangedFile, entry: ZipDirectoryEntry, inner: string, label: string): Promise<Uint8Array> {
  const nameBytes = utf8Encode(inner);
  const zip = new Uint8Array(30 + nameBytes.length + entry.compressedSize + 46 + nameBytes.length + 22);
  writeOneEntryHeaders(zip, entry, nameBytes, entry.compressedSize);
  await compressedInto(zip, 30 + nameBytes.length, file, entry, label);
  return zip;
}

/**
 * The member of the ZIP at `url` named `member`, into the cache: `{blob, size}` of the member's own
 * bytes. Throws when the ZIP does not hold it, or holds it compressed past {@link RANGED_MEMBER_MAX_BYTES}.
 */
export async function rangedZipMember(host: Host, blobs: BlobStore, url: string, member: string, name: string): Promise<{ blob: string; size: number }> {
  const file = new RangedFile(host, url);
  const entries = await directoryOf(file);
  const entry =
    entries.find((each) => entryNames(each).includes(member)) ??
    entries.find((each) => entryNames(each).some((spelled) => collapsedSpaces(spelled) === collapsedSpaces(member)));
  if (entry === undefined) throw new Error(`${member} is not in the ZIP`);
  return await memberOf(blobs, file, entry, member, name);
}

/** Where a scan found a member of a ZIP: its directory entry, so a later read needs no directory. */
export interface KnownEntry {
  /** The stored name, for a message. */
  name: string;
  localOffset: number;
  compressedSize: number;
  size: number;
  /** Eight hex digits. */
  crc32: string;
  method: number;
}

/**
 * The member of the ZIP at `url` that a scan found at `entry`, into the cache without reading the
 * directory: the local header and the compressed bytes after it. A 12 GB ZIP's directory is 11 MB (Romhacking.net's
 * archive, ADR-0105), read once by the scan rather than by every play.
 */
export async function rangedKnownMember(host: Host, blobs: BlobStore, url: string, entry: KnownEntry, name: string): Promise<{ blob: string; size: number }> {
  const known: ZipDirectoryEntry = {
    name: utf8Encode(entry.name),
    utf8: true,
    method: entry.method,
    crc32: Number.parseInt(entry.crc32, 16) >>> 0,
    compressedSize: entry.compressedSize,
    size: entry.size,
    localOffset: entry.localOffset,
  };
  // Read by the guest from the known offsets: the host would read the whole directory again each time.
  return await memberOf(blobs, new RangedFile(host, url), known, entry.name, name, { byHost: false });
}

/** The member's own bytes into the cache, a temporary: by the host when it can name it, else by the guest. */
async function memberOf(
  blobs: BlobStore,
  file: RangedFile,
  entry: ZipDirectoryEntry,
  member: string,
  name: string,
  options: { byHost?: boolean } = {},
): Promise<{ blob: string; size: number }> {
  const stored = options.byHost === false ? null : hostMemberName(entry);
  if (stored !== null) {
    const fetched = await blobs.fetch(file.url, name, { temporary: true, member: stored });
    return { blob: fetched.blob, size: fetched.size };
  }
  if (entry.compressedSize > RANGED_MEMBER_MAX_BYTES) {
    throw new Error(`${member} is ${entry.compressedSize} bytes compressed, over the ${RANGED_MEMBER_MAX_BYTES} read by range`);
  }

  if (entry.method === 0) {
    const data = new Uint8Array(entry.compressedSize);
    await compressedInto(data, 0, file, entry, member);
    return { blob: await blobs.putTemporary(name, data), size: data.length };
  }
  // Compressed: the bytes go straight into a one-entry ZIP, and the host extracts the member from it.
  const zip = await oneEntryZip(file, entry, "member", member);
  const wrapper = await blobs.putTemporary(`${name}.zip`, zip);
  try {
    const archive = await blobs.reopen(wrapper, zip.length, file.url);
    const extracted = await blobs.extract(wrapper, archive.members[0]!);
    return { blob: extracted.ref, size: extracted.size };
  } finally {
    await blobs.discard([wrapper], "a ZIP written to extract a member read by range");
  }
}

/**
 * The files of the ZIP at `url`, from its central directory read by range: each stored name (as
 * `entryNames` reads it first), its size and its CRC-32 (eight lower-case hex digits). For a pack whose
 * listing by archive.org is over `http.fetch`'s 10 MiB (ADR-0041): ZX Spectrum's TOSEC pack lists 44,528
 * members in 18 MB of HTML, while its directory is 7.2 MB, read in a chunk per 8 MiB. And for a pack of
 * loose files, whose CRC-32s the listing does not give (ADR-0100).
 */
export async function rangedZipFiles(host: Host, url: string): Promise<ZipFile[]> {
  return filesOf(await directoryOf(new RangedFile(host, url)));
}

export interface ZipFile {
  name: string;
  size: number;
  crc32: string;
}

/**
 * {@link rangedZipFiles} of several ZIPs of one item, their tails read together (`http.fetchMany`): a DAT
 * ZIP's whole directory is nearly always in its tail. Null for a ZIP that could not be read, for the
 * caller to ask for alone.
 */
export async function rangedZipsFiles(host: Host, urls: readonly string[]): Promise<Array<ZipFile[] | null>> {
  if (urls.length === 0) return [];
  const answers = await withArchiveAccount(
    host,
    urls[0]!,
    async (auth) => await host.http.fetchMany(urls.map((url) => ({ url, headers: { ...auth, Range: `bytes=-${TAIL_BYTES}` }, timeoutMs: RANGE_TIMEOUT_MS }))),
    (all) => all.map((answer) => ("error" in answer ? 0 : answer.status)).find((status) => status === 401 || status === 403) ?? null,
  );
  const out: Array<ZipFile[] | null> = [];
  for (const [at, url] of urls.entries()) {
    const answer = answers[at];
    try {
      out.push(answer === undefined || "error" in answer ? null : filesOf(await directoryFrom(new RangedFile(host, url), rangeRead(answer, url))));
    } catch {
      out.push(null);
    }
  }
  return out;
}

function filesOf(entries: readonly ZipDirectoryEntry[]): ZipFile[] {
  const files: ZipFile[] = [];
  for (const entry of entries) {
    const name = entryNames(entry)[0] ?? "";
    if (name === "" || name.endsWith("/") || !(entry.size > 0)) continue;
    files.push({ name, size: entry.size, crc32: (entry.crc32 >>> 0).toString(16).padStart(8, "0") });
  }
  return files;
}

/**
 * The smallest indexed ZIP worth reading one member of by range rather than downloading whole.
 * Measured 2026-12-17 on archive.org: a ranged read of a member (tail, local header, bytes) took 4.5 s
 * from a 216.7 MB ZIP, which downloaded whole at about 2.9 MB/s; a download of this size takes as long.
 */
export const RANGED_ARCHIVE_MIN_BYTES = 16 * 1024 * 1024;

/**
 * The member of the ZIP at `url` that is the wanted file by its directory's CRC-32 and size (one named
 * like `wanted.rom` first among equals): `{member, fallback}`, its stored name for the host to take out
 * alone (`verifyZipMember`) plus a guest ranged-read fallback (returning null past
 * {@link RANGED_MEMBER_MAX_BYTES} or in a method Ether does not open) when the host read faults without verifying
 * bytes; or, when that name is not UTF-8, the member read by range into a one-entry ZIP of its own
 * (`{blob, size}`, a temporary), for the caller to check like any archive. Null when the directory holds
 * no such member, or only one the guest would read compressed past {@link RANGED_MEMBER_MAX_BYTES}: the
 * caller then fetches the archive as it would have.
 */
export async function rangedMemberArchive(
  host: Host,
  blobs: BlobStore,
  url: string,
  wanted: { rom: string; crc32: string; size: number },
  name: string,
): Promise<{ member: string; fallback: () => Promise<{ blob: string; size: number } | null> } | { blob: string; size: number } | null> {
  const crc = Number.parseInt(wanted.crc32, 16);
  if (!/^[0-9a-f]{1,8}$/i.test(wanted.crc32.trim()) || !Number.isFinite(crc)) return null;
  const file = new RangedFile(host, url);
  const matches = (await directoryOf(file)).filter((entry) => entry.crc32 === crc && entry.size === wanted.size);
  const base = (path: string): string => path.slice(path.lastIndexOf("/") + 1).toLowerCase();
  const entry = matches.find((each) => entryNames(each).some((spelled) => base(spelled) === base(wanted.rom))) ?? matches[0];
  if (entry === undefined) return null;
  const readGuest = async (): Promise<{ blob: string; size: number } | null> => {
    if (entry.compressedSize > RANGED_MEMBER_MAX_BYTES || !ZIP_METHODS.has(entry.method)) return null;
    const zip = await oneEntryZip(file, entry, wanted.rom.slice(wanted.rom.lastIndexOf("/") + 1), wanted.rom);
    return { blob: await blobs.putTemporary(`${name}.zip`, zip), size: zip.length };
  };
  const stored = hostMemberName(entry);
  if (stored !== null) return { member: stored, fallback: readGuest };
  return await readGuest();
}

/** The most members read together (`http.fetchMany`'s 64 requests) and their bytes (its 10 MiB for all answers). */
const TOGETHER_MEMBERS = 64;
const TOGETHER_BYTES = 8 * 1024 * 1024;
/** Read past a member's own bytes: its local header's extra field may be longer than the directory's. */
const LOCAL_EXTRA_SLACK = 256;

/**
 * Several members of the ZIP at `url`, each into a one-entry ZIP of its own: the directory read once and
 * the members' bytes together (`http.fetchMany`), where one at a time reads the directory twice each.
 * Matched by CRC-32 and size, for the caller to check by digest. Null for a member the directory does not
 * hold, one too large to share an answer, or one whose read failed: each is then fetched by itself.
 */
export async function rangedMembersTogether(
  host: Host,
  url: string,
  wanted: ReadonlyArray<{ rom: string; crc32: string; size: number }>,
): Promise<Array<Uint8Array | null>> {
  const out: Array<Uint8Array | null> = wanted.map(() => null);
  const entries = await directoryOf(new RangedFile(host, url));
  const spanOf = (entry: ZipDirectoryEntry): number => 30 + entry.name.length + LOCAL_EXTRA_SLACK + entry.compressedSize;
  const batches: Array<Array<{ at: number; entry: ZipDirectoryEntry }>> = [];
  let bytes = 0;
  wanted.forEach((want, at) => {
    const crc = Number.parseInt(want.crc32, 16);
    const entry = entries.find((each) => each.crc32 === crc && each.size === want.size);
    if (entry === undefined || spanOf(entry) > TOGETHER_BYTES) return;
    const last = batches[batches.length - 1];
    if (last === undefined || last.length >= TOGETHER_MEMBERS || bytes + spanOf(entry) > TOGETHER_BYTES) {
      batches.push([{ at, entry }]);
      bytes = spanOf(entry);
    } else {
      last.push({ at, entry });
      bytes += spanOf(entry);
    }
  });
  for (const batch of batches) {
    const answers = await withArchiveAccount(
      host,
      url,
      async (auth) =>
        await host.http.fetchMany(
          batch.map(({ entry }) => ({
            url,
            headers: { ...auth, Range: `bytes=${entry.localOffset}-${entry.localOffset + spanOf(entry) - 1}` },
            timeoutMs: RANGE_TIMEOUT_MS,
          })),
        ),
      (all) => all.map((answer) => ("error" in answer ? 0 : answer.status)).find((status) => status === 401 || status === 403) ?? null,
    );
    batch.forEach(({ at, entry }, index) => {
      const answer = answers[index];
      if (answer === undefined || "error" in answer || answer.status !== 206) return;
      const read = bodyOf(answer);
      if (read.length < 30 || viewOf(read).getUint32(0, true) !== LOCAL_SIG) return;
      const start = 30 + viewOf(read).getUint16(26, true) + viewOf(read).getUint16(28, true);
      if (start + entry.compressedSize > read.length) return;
      const rom = wanted[at]!.rom;
      const nameBytes = utf8Encode(rom.slice(rom.lastIndexOf("/") + 1));
      const zip = new Uint8Array(30 + nameBytes.length + entry.compressedSize + 46 + nameBytes.length + 22);
      writeOneEntryHeaders(zip, entry, nameBytes, entry.compressedSize);
      zip.set(read.subarray(start, start + entry.compressedSize), 30 + nameBytes.length);
      out[at] = zip;
    });
  }
  return out;
}
