// BPS, UPS, IPS, VCDIFF (xdelta3) and PPF patches, read and applied in the guest (ADR-0101, ADR-0105).
//
// BPS and UPS say in their footer what they were made from and what they make: the source's and the
// target's CRC-32, and (in the header) both sizes. That is what lets a patched game be catalogued
// before anything is patched, and its result checked after: the footer's target CRC-32 and size are
// the game's file, as a DAT's are. IPS says neither, so an IPS result is catalogued only from a scan
// that applied it and hashed what it made (Romhacking.net's, ADR-0105); its checksums are the scan's.
// VCDIFF (xdelta3) checks each window by its Adler-32; PPF, like IPS, says nothing of its base.
//
// **The work is native copies, not a loop over every byte.** The guest is QuickJS, where a loop step
// costs about half a microsecond and a 32 MiB file's bytes would take tens of seconds one by one
// (the ether-plugins skill's runtime notes). A BPS patch is a list of runs (read from the source,
// written out, copied from the source or from what was already made), so each run is one
// `Uint8Array.set` or `copyWithin`; a UPS patch copies the source whole and loops only over the bytes
// it changes. The per-step work is the patch's size, not the file's.
//
// The checksums are not computed here: the patched bytes are put in the cache and Ether's `cache.stat`
// hashes them (`intake/patched.ts`), which a guest CRC-32 over 32 MiB could not do in its time.

/** What a patch's header and footer say: its format, and the file it was made from and makes. */
export interface PatchFooter {
  format: "bps" | "ups";
  sourceSize: number;
  targetSize: number;
  /** Lower-case, 8 hex digits, as a DAT writes them. */
  sourceCrc32: string;
  targetCrc32: string;
}

const FOOTER_BYTES = 12;

/** A patch's number at `at`: seven bits a byte, the last with its top bit set, each byte after the first one more. */
function readNumber(patch: Uint8Array, cursor: { at: number }, end: number): number {
  let data = 0;
  let shift = 1;
  for (;;) {
    if (cursor.at >= end) throw new Error("the patch ends inside a number");
    const x = patch[cursor.at++]!;
    data += (x & 0x7f) * shift;
    if ((x & 0x80) !== 0) return data;
    shift *= 128;
    data += shift;
    if (!Number.isSafeInteger(data)) throw new Error("the patch holds a number too large to be a size");
  }
}

function crcAt(patch: Uint8Array, at: number): string {
  const value = (patch[at]! | (patch[at + 1]! << 8) | (patch[at + 2]! << 16) | (patch[at + 3]! << 24)) >>> 0;
  return value.toString(16).padStart(8, "0");
}

function formatOf(patch: Uint8Array): "bps" | "ups" | null {
  if (patch.length < 4 + FOOTER_BYTES) return null;
  const magic = String.fromCharCode(patch[0]!, patch[1]!, patch[2]!, patch[3]!);
  return magic === "BPS1" ? "bps" : magic === "UPS1" ? "ups" : null;
}

const IPS_MAGIC = "PATCH";

function isIps(patch: Uint8Array): boolean {
  if (patch.length < IPS_MAGIC.length + 3) return false;
  for (let at = 0; at < IPS_MAGIC.length; at += 1) if (patch[at] !== IPS_MAGIC.charCodeAt(at)) return false;
  return true;
}

/** The formats applied here. */
export type PatchFormat = "bps" | "ups" | "ips" | "xdelta" | "ppf";
export const PATCH_FORMATS: readonly string[] = ["bps", "ups", "ips", "xdelta", "ppf"];

function isVcdiff(patch: Uint8Array): boolean {
  return patch.length >= 5 && patch[0] === 0xd6 && patch[1] === 0xc3 && patch[2] === 0xc4 && patch[3] === 0;
}

function isPpf(patch: Uint8Array): boolean {
  return patch.length >= 6 && patch[0] === 0x50 && patch[1] === 0x50 && patch[2] === 0x46 && patch[3]! >= 0x31 && patch[3]! <= 0x33 && patch[4] === 0x30;
}

/** A patch's format by its magic, or null for any other. */
export function patchFormat(patch: Uint8Array): PatchFormat | null {
  return formatOf(patch) ?? (isIps(patch) ? "ips" : isVcdiff(patch) ? "xdelta" : isPpf(patch) ? "ppf" : null);
}

/** The patch's format, sizes and checksums, or null when it is neither a BPS nor a UPS patch. */
export function patchFooter(patch: Uint8Array): PatchFooter | null {
  const format = formatOf(patch);
  if (format === null) return null;
  const end = patch.length - FOOTER_BYTES;
  try {
    const cursor = { at: 4 };
    const sourceSize = readNumber(patch, cursor, end);
    const targetSize = readNumber(patch, cursor, end);
    return { format, sourceSize, targetSize, sourceCrc32: crcAt(patch, end), targetCrc32: crcAt(patch, end + 4) };
  } catch {
    return null;
  }
}

/**
 * The file `patch` makes of `source`. Throws when the patch is of none of the formats, a BPS, UPS or
 * PPF2 patch was made for a file of another size, a VCDIFF window's Adler-32 is not what it made, or
 * the patch runs past either file. The result is not checked
 * here: its CRC-32 is the caller's to compare with the footer's, or with the scan's for IPS.
 */
export function applyPatch(source: Uint8Array, patch: Uint8Array): Uint8Array {
  if (isIps(patch)) return applyIps(source, patch);
  if (isVcdiff(patch)) return applyVcdiff(source, patch);
  if (isPpf(patch)) return applyPpf(source, patch);
  const format = formatOf(patch);
  if (format === null) throw new Error("not a BPS, UPS, IPS, VCDIFF or PPF patch");
  const end = patch.length - FOOTER_BYTES;
  const cursor = { at: 4 };
  const sourceSize = readNumber(patch, cursor, end);
  const targetSize = readNumber(patch, cursor, end);
  if (sourceSize !== source.length) throw new Error(`the patch was made for a ${sourceSize}-byte file, and this one is ${source.length}`);
  return format === "bps" ? applyBps(source, patch, cursor, end, targetSize) : applyUps(source, patch, cursor, end, targetSize);
}

function applyBps(source: Uint8Array, patch: Uint8Array, cursor: { at: number }, end: number, targetSize: number): Uint8Array {
  const metadata = readNumber(patch, cursor, end);
  cursor.at += metadata;
  const target = new Uint8Array(targetSize);
  let out = 0;
  let sourceRelative = 0;
  let targetRelative = 0;
  const past = (): Error => new Error("the patch runs past the end of a file");
  while (cursor.at < end) {
    const data = readNumber(patch, cursor, end);
    const command = data % 4;
    const length = Math.floor(data / 4) + 1;
    if (out + length > targetSize) throw past();
    if (command === 0) {
      // SourceRead: the source's bytes at the same place.
      if (out + length > source.length) throw past();
      target.set(source.subarray(out, out + length), out);
    } else if (command === 1) {
      // TargetRead: the patch's own bytes.
      if (cursor.at + length > end) throw past();
      target.set(patch.subarray(cursor.at, cursor.at + length), out);
      cursor.at += length;
    } else {
      const offset = readNumber(patch, cursor, end);
      const delta = (offset % 2 === 1 ? -1 : 1) * Math.floor(offset / 2);
      if (command === 2) {
        // SourceCopy: the source's bytes from anywhere.
        sourceRelative += delta;
        if (sourceRelative < 0 || sourceRelative + length > source.length) throw past();
        target.set(source.subarray(sourceRelative, sourceRelative + length), out);
        sourceRelative += length;
      } else {
        // TargetCopy: bytes already made, copied forwards one at a time in the format's terms, so a
        // copy that overlaps what it writes repeats its run. Done as runs of at most the distance back,
        // each of which does not overlap, and a run of one byte as a fill.
        targetRelative += delta;
        if (targetRelative < 0 || targetRelative >= out) throw past();
        const distance = out - targetRelative;
        if (distance === 1) target.fill(target[targetRelative]!, out, out + length);
        else {
          for (let done = 0; done < length; ) {
            const run = Math.min(distance, length - done);
            target.copyWithin(out + done, targetRelative + done, targetRelative + done + run);
            done += run;
          }
        }
        targetRelative += length;
      }
    }
    out += length;
  }
  if (out !== targetSize) throw new Error(`the patch made ${out} of the ${targetSize} bytes it names`);
  return target;
}

function applyUps(source: Uint8Array, patch: Uint8Array, cursor: { at: number }, end: number, targetSize: number): Uint8Array {
  const target = new Uint8Array(targetSize);
  target.set(source.length <= targetSize ? source : source.subarray(0, targetSize));
  let at = 0;
  while (cursor.at < end) {
    at += readNumber(patch, cursor, end);
    for (;;) {
      if (cursor.at >= end) throw new Error("the patch runs past the end of a file");
      const x = patch[cursor.at++]!;
      if (x === 0) break;
      if (at >= targetSize) throw new Error("the patch runs past the end of a file");
      target[at] = target[at]! ^ x;
      at += 1;
    }
    at += 1;
  }
  return target;
}

/**
 * IPS: records of a three-byte offset and a two-byte length, then that many bytes; a length of zero is
 * a run (a two-byte count and the byte repeated). `EOF` ends the records, and three bytes after it, when
 * present, are the size to truncate to. A record past the source's end grows the file, zero-filled.
 * Two passes, the first only reading the records' ends, so the result is allocated once.
 */
function applyIps(source: Uint8Array, patch: Uint8Array): Uint8Array {
  const records: Array<[offset: number, at: number, length: number, run: boolean]> = [];
  let size = source.length;
  let at = IPS_MAGIC.length;
  let truncate: number | null = null;
  const short = (): Error => new Error("the patch ends inside a record");
  for (;;) {
    if (at + 3 > patch.length) throw new Error("the patch has no EOF");
    const offset = (patch[at]! << 16) | (patch[at + 1]! << 8) | patch[at + 2]!;
    if (offset === 0x454f46 /* "EOF" */) {
      at += 3;
      // A patch may legitimately write a record at 0x454f46; it is told from the end by what follows.
      if (at === patch.length) break;
      if (at + 3 === patch.length) {
        truncate = (patch[at]! << 16) | (patch[at + 1]! << 8) | patch[at + 2]!;
        break;
      }
      at -= 3;
    }
    if (at + 5 > patch.length) throw short();
    const length = (patch[at + 3]! << 8) | patch[at + 4]!;
    at += 5;
    if (length === 0) {
      if (at + 3 > patch.length) throw short();
      const count = (patch[at]! << 8) | patch[at + 1]!;
      records.push([offset, at + 2, count, true]);
      size = Math.max(size, offset + count);
      at += 3;
    } else {
      if (at + length > patch.length) throw short();
      records.push([offset, at, length, false]);
      size = Math.max(size, offset + length);
      at += length;
    }
  }
  const target = new Uint8Array(truncate ?? size);
  target.set(source.length <= target.length ? source : source.subarray(0, target.length));
  for (const [offset, from, length, run] of records) {
    if (offset >= target.length) continue;
    const end = Math.min(target.length, offset + length);
    if (run) target.fill(patch[from]!, offset, end);
    else target.set(patch.subarray(from, from + (end - offset)), offset);
  }
  return target;
}

// ---------------------------------------------------------------------------------------------------
// VCDIFF (RFC 3284), as xdelta3 writes it
// ---------------------------------------------------------------------------------------------------

const VCD_NOOP = 0;
const VCD_ADD = 1;
const VCD_RUN = 2;
const VCD_COPY = 3;
const NEAR_SLOTS = 4;
const SAME_SLOTS = 3;

/** One entry of a code table: up to two instructions, each a type, a size (0: read it) and a mode. */
type Code = [type1: number, size1: number, mode1: number, type2: number, size2: number, mode2: number];

/** RFC 3284's default code table (section 5.6), built as the RFC lays it out. */
function defaultCodeTable(): Code[] {
  const table: Code[] = [[VCD_RUN, 0, 0, VCD_NOOP, 0, 0]];
  for (let size = 0; size <= 17; size += 1) table.push([VCD_ADD, size, 0, VCD_NOOP, 0, 0]);
  const modes = 2 + NEAR_SLOTS + SAME_SLOTS;
  for (let mode = 0; mode < modes; mode += 1) {
    table.push([VCD_COPY, 0, mode, VCD_NOOP, 0, 0]);
    for (let size = 4; size <= 18; size += 1) table.push([VCD_COPY, size, mode, VCD_NOOP, 0, 0]);
  }
  for (let mode = 0; mode < modes; mode += 1) {
    const copies = mode < 2 + NEAR_SLOTS ? [4, 5, 6] : [4];
    for (let add = 1; add <= 4; add += 1) for (const copy of copies) table.push([VCD_ADD, add, 0, VCD_COPY, copy, mode]);
  }
  for (let mode = 0; mode < modes; mode += 1) table.push([VCD_COPY, 4, mode, VCD_ADD, 1, 0]);
  return table;
}

let codeTable: Code[] | null = null;

/** A VCDIFF integer: seven bits a byte, most significant first, the last byte's top bit clear. */
function vcdiffInt(bytes: Uint8Array, cursor: { at: number }, end: number): number {
  let value = 0;
  for (;;) {
    if (cursor.at >= end) throw new Error("the patch ends inside a number");
    const x = bytes[cursor.at++]!;
    value = value * 128 + (x & 0x7f);
    if (!Number.isSafeInteger(value)) throw new Error("the patch holds a number too large to be a size");
    if ((x & 0x80) === 0) return value;
  }
}

function adler32(bytes: Uint8Array): number {
  let a = 1;
  let b = 0;
  // In blocks short enough that the sums cannot pass 2^53 before they are reduced.
  for (let start = 0; start < bytes.length; start += 5552) {
    const stop = Math.min(bytes.length, start + 5552);
    for (let i = start; i < stop; i += 1) {
      a += bytes[i]!;
      b += a;
    }
    a %= 65521;
    b %= 65521;
  }
  return (b * 65536 + a) >>> 0;
}

/**
 * VCDIFF, xdelta3's format: windows, each made from a segment of the source (or of what earlier
 * windows made) and the window's own target so far, by instructions of RFC 3284's default code table.
 * xdelta3's extensions are read: its application header skipped, and each window's Adler-32 of what it
 * makes checked, which is what holds an xdelta result to the file it was made for. Secondary
 * compression and a code table of the patch's own are refused.
 */
function applyVcdiff(source: Uint8Array, patch: Uint8Array): Uint8Array {
  codeTable ??= defaultCodeTable();
  const table = codeTable;
  const end = patch.length;
  const cursor = { at: 4 };
  const indicator = patch[cursor.at++]!;
  if ((indicator & 0x01) !== 0) throw new Error("an xdelta patch with secondary compression");
  if ((indicator & 0x02) !== 0) throw new Error("an xdelta patch with its own code table");
  if ((indicator & 0x04) !== 0) {
    const length = vcdiffInt(patch, cursor, end);
    cursor.at += length;
  }
  const windows: Uint8Array[] = [];
  let made = 0;
  const past = (): Error => new Error("the patch runs past the end of a file");
  while (cursor.at < end) {
    const windowIndicator = patch[cursor.at++]!;
    let segment: Uint8Array = new Uint8Array(0);
    if ((windowIndicator & 0x03) !== 0) {
      const length = vcdiffInt(patch, cursor, end);
      const position = vcdiffInt(patch, cursor, end);
      if ((windowIndicator & 0x01) !== 0) {
        if (position + length > source.length) throw new Error("made for another base: its source segment is past the file's end");
        segment = source.subarray(position, position + length);
      } else {
        if (position + length > made) throw past();
        segment = joined(windows, made).subarray(position, position + length);
      }
    }
    const deltaLength = vcdiffInt(patch, cursor, end);
    const deltaEnd = cursor.at + deltaLength;
    if (deltaEnd > end) throw past();
    const targetLength = vcdiffInt(patch, cursor, deltaEnd);
    const deltaIndicator = patch[cursor.at++]!;
    if (deltaIndicator !== 0) throw new Error("an xdelta patch with secondary compression");
    const dataLength = vcdiffInt(patch, cursor, deltaEnd);
    const instLength = vcdiffInt(patch, cursor, deltaEnd);
    const addrLength = vcdiffInt(patch, cursor, deltaEnd);
    let checksum: number | null = null;
    if ((windowIndicator & 0x04) !== 0) {
      if (cursor.at + 4 > deltaEnd) throw past();
      checksum = ((patch[cursor.at]! << 24) | (patch[cursor.at + 1]! << 16) | (patch[cursor.at + 2]! << 8) | patch[cursor.at + 3]!) >>> 0;
      cursor.at += 4;
    }
    const data = { at: cursor.at };
    const dataEnd = data.at + dataLength;
    const inst = { at: dataEnd };
    const instEnd = inst.at + instLength;
    const addr = { at: instEnd };
    const addrEnd = addr.at + addrLength;
    if (addrEnd > deltaEnd) throw past();

    const target = new Uint8Array(targetLength);
    let out = 0;
    const near = new Array<number>(NEAR_SLOTS).fill(0);
    let nextSlot = 0;
    const same = new Array<number>(SAME_SLOTS * 256).fill(0);
    const segmentLength = segment.length;
    const run = (type: number, size: number, mode: number): void => {
      if (out + size > targetLength) throw past();
      if (type === VCD_ADD) {
        if (data.at + size > dataEnd) throw past();
        target.set(patch.subarray(data.at, data.at + size), out);
        data.at += size;
      } else if (type === VCD_RUN) {
        if (data.at >= dataEnd) throw past();
        target.fill(patch[data.at++]!, out, out + size);
      } else {
        const here = segmentLength + out;
        let address: number;
        if (mode === 0) address = vcdiffInt(patch, addr, addrEnd);
        else if (mode === 1) address = here - vcdiffInt(patch, addr, addrEnd);
        else if (mode < 2 + NEAR_SLOTS) address = near[mode - 2]! + vcdiffInt(patch, addr, addrEnd);
        else {
          if (addr.at >= addrEnd) throw past();
          address = same[(mode - 2 - NEAR_SLOTS) * 256 + patch[addr.at++]!]!;
        }
        near[nextSlot] = address;
        nextSlot = (nextSlot + 1) % NEAR_SLOTS;
        same[address % (SAME_SLOTS * 256)] = address;
        if (address < 0 || address >= here) throw past();
        let done = 0;
        // From the segment, as far as the copy reaches into it.
        if (address < segmentLength) {
          const take = Math.min(size, segmentLength - address);
          target.set(segment.subarray(address, address + take), out);
          done = take;
        }
        // Then from this window's target: runs no longer than the distance back, so none overlaps what it writes.
        while (done < size) {
          const from = address + done - segmentLength;
          const distance = out + done - from;
          const take = Math.min(distance, size - done);
          if (distance === 1) target.fill(target[from]!, out + done, out + size);
          else target.copyWithin(out + done, from, from + take);
          done += distance === 1 ? size - done : take;
        }
      }
      out += size;
    };
    while (inst.at < instEnd) {
      const code = table[patch[inst.at++]!]!;
      for (const [type, fixed, mode] of [code.slice(0, 3), code.slice(3, 6)] as Array<[number, number, number]>) {
        if (type === VCD_NOOP) continue;
        run(type, fixed === 0 ? vcdiffInt(patch, inst, instEnd) : fixed, mode);
      }
    }
    if (out !== targetLength) throw new Error(`a window made ${out} of the ${targetLength} bytes it names`);
    if (checksum !== null && adler32(target) !== checksum) throw new Error("a window's Adler-32 is not what it made: made for another base");
    windows.push(target);
    made += targetLength;
    cursor.at = deltaEnd;
  }
  return joined(windows, made);
}

/** The windows made so far as one file. */
function joined(windows: readonly Uint8Array[], length: number): Uint8Array {
  if (windows.length === 1) return windows[0]!;
  const out = new Uint8Array(length);
  let at = 0;
  for (const window of windows) {
    out.set(window, at);
    at += window.length;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------
// PPF
// ---------------------------------------------------------------------------------------------------

const PPF_DIZ = "@BEGIN_FILE_ID.DIZ";

/**
 * PPF 1, 2 and 3: records of an offset (four bytes, eight in PPF3), a length byte and that many bytes,
 * written in place. PPF2 names the source's size; PPF2 and PPF3 may carry a 1024-byte block of a disc
 * image to check, which a cartridge has not, so such a patch is refused. A FILE_ID.DIZ at the end, and
 * PPF3's undo bytes, are skipped.
 */
function applyPpf(source: Uint8Array, patch: Uint8Array): Uint8Array {
  const version = patch[3]! - 0x30;
  const u32 = (at: number): number => (patch[at]! | (patch[at + 1]! << 8) | (patch[at + 2]! << 16) | (patch[at + 3]! << 24)) >>> 0;
  let at: number;
  let undo = false;
  if (version === 1) at = 56;
  else if (version === 2) {
    if (patch.length < 1084) throw new Error("the patch ends inside its header");
    const size = u32(56);
    if (size !== source.length) throw new Error(`the patch was made for a ${size}-byte file, and this one is ${source.length}`);
    at = 1084;
  } else {
    if (patch.length < 60) throw new Error("the patch ends inside its header");
    if (patch[57] !== 0) throw new Error("a PPF patch that checks a block of a disc image");
    undo = patch[58] !== 0;
    at = 60;
  }
  let end = patch.length;
  const diz = indexOf(patch, PPF_DIZ, at);
  if (diz >= 0) end = diz;
  const records: Array<[offset: number, from: number, length: number]> = [];
  let size = source.length;
  const offsetBytes = version === 3 ? 8 : 4;
  while (at < end) {
    if (at + offsetBytes + 1 > end) throw new Error("the patch ends inside a record");
    const offset = version === 3 ? u32(at) + u32(at + 4) * 2 ** 32 : u32(at);
    const length = patch[at + offsetBytes]!;
    at += offsetBytes + 1;
    if (at + length > end) throw new Error("the patch ends inside a record");
    records.push([offset, at, length]);
    size = Math.max(size, offset + length);
    at += length * (undo ? 2 : 1);
  }
  if (!Number.isSafeInteger(size) || size > 2 ** 31) throw new Error("the patch writes past any file this could hold");
  const target = new Uint8Array(size);
  target.set(source);
  for (const [offset, from, length] of records) target.set(patch.subarray(from, from + length), offset);
  return target;
}

/** Where `text` first occurs in `bytes` at or after `from`, or -1. */
function indexOf(bytes: Uint8Array, text: string, from: number): number {
  const first = text.charCodeAt(0);
  for (let at = bytes.indexOf(first, from); at >= 0 && at + text.length <= bytes.length; at = bytes.indexOf(first, at + 1)) {
    let match = true;
    for (let i = 1; i < text.length && match; i += 1) match = bytes[at + i] === text.charCodeAt(i);
    if (match) return at;
  }
  return -1;
}
