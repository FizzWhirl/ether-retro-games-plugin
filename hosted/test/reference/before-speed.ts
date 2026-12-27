// The conversion, grouping and packing code as it was before it was made faster (v0.49.0).
//
// Kept only as an oracle: `test/same-output.test.ts` runs each rewritten function and its original
// here on the same generated inputs and requires the same answer, so a speed-up can never quietly
// become a behaviour change. Nothing in `src/` imports this. Copied verbatim apart from `export`s
// and the imports, which point at the unchanged helpers.

import type { RomSignature } from "../../src/sources/hasheous.ts";
import { regionToken, SIGNATURE_SOURCES } from "../../src/sources/hasheous.ts";
import { foldUnicode, REGION_TOKENS, discNumber, sequenceNumber } from "../../src/sources/titles.ts";
import type { StoredGame } from "../../src/sources/store.ts";
import { decodeEntities, type XmlEvent } from "../../src/sources/reader.ts";
import { setLayout, SET_PARTS_BUDGET_BYTES, type SetFile, type SetPart } from "../../src/sources/zip-layout.ts";
import { SHA1_ENTRY_BYTES, CRC32_ENTRY_BYTES, UNKNOWN_SIZE, type PackedRecord } from "../../src/packed.ts";

// ---------------------------------------------------------------------------------------------
// titles.ts

const REVISION = /^(?:rev(?:ision)?\s+[0-9a-z]+|v[0-9]+(?:\.[0-9]+)*)$/i;
const PARENTHETICAL = /\(([^()]*)\)/g;

interface Qualifiers {
  base: string;
  region: string;
  revision: string;
}

export function parseQualifiers(title: string): Qualifiers {
  if (!title) return { base: "", region: "", revision: "" };
  // No parenthesis, no qualifier: the loop below would find nothing to consume. Most names are
  // like this, and in the guest `matchAll` alone costs more than the rest of the call.
  if (title.indexOf("(") < 0) {
    return { base: title.replace(/\s+/g, " ").trim() || title, region: "", revision: "" };
  }
  let region = "";
  let revision = "";
  const consumed = new Set<string>();

  for (const match of title.matchAll(PARENTHETICAL)) {
    const group = match[1] ?? "";
    for (const raw of group.split(",")) {
      const token = raw.trim();
      if (!token) continue;
      if (!region && REGION_TOKENS.has(token.toLowerCase())) {
        region = token;
        consumed.add(group);
        continue;
      }
      if (!revision && REVISION.test(token)) {
        revision = token;
        consumed.add(group);
      }
    }
  }

  let base = title;
  for (const group of consumed) base = base.replace(`(${group})`, "");
  base = base.replace(/\s+/g, " ").trim();
  return { base: base || title, region, revision };
}

export function partOrder(names: string[]): number[] {
  return names
    .map((name, index) => ({ index, key: [sequenceNumber(name), discNumber(name) ?? 0, name] as const }))
    .sort((a, b) => {
      for (let i = 0; i < 2; i += 1) {
        if (a.key[i] !== b.key[i]) return (a.key[i] as number) - (b.key[i] as number);
      }
      return (a.key[2] as string).localeCompare(b.key[2] as string);
    })
    .map((entry) => entry.index);
}


// ---------------------------------------------------------------------------------------------
// ids.ts

export function platformId(slug: string): number {
  let crc = 0xffffffff;
  for (let i = 0; i < slug.length; i += 1) {
    crc ^= slug.charCodeAt(i);
    for (let bit = 0; bit < 8; bit += 1) {
      crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0 & 0x7fffffff;
}

export function identityKey(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^0-9a-z]+/g, " ")
    .trim();
}

// ---------------------------------------------------------------------------------------------
// hasheous.ts

const DIGITAL_ONLY = /\.(pkg|rap|edat|pbp)$/i;
export function isDigitalOnly(record: RomSignature): boolean {
  return DIGITAL_ONLY.test(record.romName);
}

export function sourcesIn(records: readonly RomSignature[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const record of records) {
    const key = record.source || "(unlabelled)";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return new Map([...counts].sort((a, b) => b[1] - a[1]));
}

export function bestSource(records: readonly RomSignature[]): string | null {
  const present = sourcesIn(records);
  for (const candidate of SIGNATURE_SOURCES) {
    if ((present.get(candidate) ?? 0) > 0) return candidate;
  }
  return null;
}

function hasRegion(name: string): boolean {
  return parseQualifiers(name).region !== "";
}

function discNumberFree(name: string): boolean {
  return !/\(\s*disc\s*[0-9ivx]+\s*\)/i.test(name);
}

export function disambiguate(records: readonly RomSignature[]): Array<{ name: string; record: RomSignature }> {
  const qualify = (name: string, record: RomSignature): string =>
    record.region && !hasRegion(name) && discNumberFree(name) ? `${name} (${regionToken(record.region)})` : name;
  const qualified = records.map((record) => ({ name: qualify(record.gameName, record), record }));

  const groups = new Map<string, number[]>();
  qualified.forEach(({ name }, index) => {
    const group = groups.get(name);
    if (group) group.push(index);
    else groups.set(name, [index]);
  });

  const named = qualified.map((entry) => ({ ...entry }));
  // **A version is a file stem, not a file.** A disc dump is a `.bin` and a `.cue` with one stem;
  // counting files made every disc look like two versions of itself, and each file became a game of
  // its own. Files that share a stem stay together. A repeated file name is another version only
  // when the whole stem repeats (two `Tetris.gb`, or two complete `.bin` and `.cue` pairs); a lone
  // repeat is an alternative copy of one file (Redump lists some discs with two `.cue` sheets), and
  // only its first copy is kept, because a set cannot hold two parts with one name.
  const versionKey = new Map<number, string>();
  const dropped = new Set<number>();
  for (const members of groups.values()) {
    const byStem = new Map<string, number[]>();
    for (const index of members) {
      const stem = fileStem(qualified[index]!.record.romName).toLowerCase();
      const list = byStem.get(stem) ?? [];
      list.push(index);
      byStem.set(stem, list);
    }
    for (const [stem, list] of byStem) {
      const counts = new Map<string, number>();
      for (const index of list) {
        const romName = qualified[index]!.record.romName.toLowerCase();
        counts.set(romName, (counts.get(romName) ?? 0) + 1);
      }
      const repeats = new Set(counts.values());
      const wholeRepeats = repeats.size === 1;
      const seen = new Map<string, number>();
      for (const index of list) {
        const romName = qualified[index]!.record.romName.toLowerCase();
        const occurrence = seen.get(romName) ?? 0;
        seen.set(romName, occurrence + 1);
        if (wholeRepeats) versionKey.set(index, `${stem}#${occurrence}`);
        else {
          versionKey.set(index, `${stem}#0`);
          if (occurrence > 0) dropped.add(index);
        }
      }
    }
  }
  const versionOf = (index: number): string => versionKey.get(index) ?? String(index);

  for (const members of groups.values()) {
    if (members.length < 2) continue;
    if (new Set(members.map(versionOf)).size < 2) continue;
    const stems = members.map((index) => fileStem(qualified[index]!.record.romName));
    const alternates = members.every((index, at) => {
      const stem = stems[at]!;
      // Folded, because a dump spells one title two ways: `Pokemon Colosseum` over `Pokémon …`.
      return foldUnicode(stem).toLowerCase().startsWith(foldUnicode(qualified[index]!.record.gameName).toLowerCase()) && !marksPiece(stem);
    });
    if (!alternates) continue;

    // A stem only one version uses names it; a stem several versions share needs the hash tail.
    const versionsPerStem = new Map<string, Set<string>>();
    members.forEach((index, at) => {
      const stem = stems[at]!.toLowerCase();
      const set = versionsPerStem.get(stem) ?? new Set<string>();
      set.add(versionOf(index));
      versionsPerStem.set(stem, set);
    });
    const firstOfVersion = new Map<string, RomSignature>();
    for (const index of members) if (!firstOfVersion.has(versionOf(index))) firstOfVersion.set(versionOf(index), qualified[index]!.record);
    members.forEach((index, at) => {
      const { name, record } = qualified[index]!;
      const stem = stems[at]!;
      named[index]!.name =
        (versionsPerStem.get(stem.toLowerCase())?.size ?? 0) === 1
          ? qualify(stem, record)
          : withTail(name, firstOfVersion.get(versionOf(index)) ?? record);
    });
  }

  // A file-derived name can still meet another version's name; a hash tail settles that, taken from
  // the version's first file so its files stay together. Names left shared on purpose (a set's
  // pieces) are not touched.
  const versionsByName = new Map<string, Set<string>>();
  const firstOf = new Map<string, RomSignature>();
  named.forEach(({ name, record }, index) => {
    const set = versionsByName.get(name) ?? new Set<string>();
    set.add(versionOf(index));
    versionsByName.set(name, set);
    const key = `${name}\u0000${versionOf(index)}`;
    if (!firstOf.has(key)) firstOf.set(key, record);
  });
  return named.flatMap(({ name, record }, index) => {
    if (dropped.has(index)) return [];
    const renamed = name !== qualified[index]!.name;
    const clash = (versionsByName.get(name)?.size ?? 0) > 1;
    const first = firstOf.get(`${name}\u0000${versionOf(index)}`) ?? record;
    return [{ name: renamed && clash && !HASH_TAIL.test(name) ? withTail(name, first) : name, record }];
  });
}

const HASH_TAIL = /\[[0-9a-f]{8}\]$/i;

function fileStem(romName: string): string {
  const base = romName.replace(/\\/g, "/").split("/").pop() ?? romName;
  return base.replace(/\.[^.]+$/, "").trim();
}

function marksPiece(stem: string): boolean {
  return sequenceNumber(stem) > 0 || /\btrack\s*[0-9]+/i.test(stem);
}

function withTail(name: string, record: RomSignature): string {
  const tail = (record.sha1 || record.crc32 || "").slice(0, 8);
  return tail ? `${name} [${tail}]` : name;
}

// ---------------------------------------------------------------------------------------------
// packed.ts

function hexToBytes(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) throw new Error(`odd-length hex: ${hex}`);
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    const byte = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    if (Number.isNaN(byte)) throw new Error(`non-hex byte in ${hex}`);
    out[i] = byte;
  }
  return out;
}

export function packRecords(records: PackedRecord[]): {
  sha1: Uint8Array;
  crc32: Uint8Array;
  sha1Duplicates: number;
  crc32Duplicates: number;
} {
  const bySha = new Map<string, { size: number | null; id: number }>();
  const byCrc = new Map<string, { size: number | null; id: number }>();
  let withCrc = 0;
  records.forEach((record, id) => {
    const sha = record.sha1.toLowerCase();
    if (!bySha.has(sha)) bySha.set(sha, { size: record.size, id });
    const crc = record.crc32?.toLowerCase();
    if (crc) {
      withCrc += 1;
      if (!byCrc.has(crc)) byCrc.set(crc, { size: record.size, id });
    }
  });

  const shaKeys = [...bySha.keys()].sort();
  const crcKeys = [...byCrc.keys()].sort();

  const shaBytes = new Uint8Array(shaKeys.length * SHA1_ENTRY_BYTES);
  const shaView = new DataView(shaBytes.buffer);
  shaKeys.forEach((hex, entry) => {
    const offset = entry * SHA1_ENTRY_BYTES;
    shaBytes.set(hexToBytes(hex), offset);
    const value = bySha.get(hex);
    const size = value?.size == null ? UNKNOWN_SIZE : value.size;
    shaView.setUint32(offset + 20, size, false);
    shaView.setUint32(offset + 24, value?.id ?? 0, false);
  });

  const crcBytes = new Uint8Array(crcKeys.length * CRC32_ENTRY_BYTES);
  const crcView = new DataView(crcBytes.buffer);
  crcKeys.forEach((hex, entry) => {
    const offset = entry * CRC32_ENTRY_BYTES;
    crcBytes.set(hexToBytes(hex), offset);
    const value = byCrc.get(hex);
    const size = value?.size == null ? UNKNOWN_SIZE : value.size;
    crcView.setUint32(offset + 4, size, false);
    crcView.setUint32(offset + 8, value?.id ?? 0, false);
  });

  return {
    sha1: shaBytes,
    crc32: crcBytes,
    sha1Duplicates: records.length - shaKeys.length,
    crc32Duplicates: withCrc - crcKeys.length,
  };
}

// ---------------------------------------------------------------------------------------------
// games-codec.ts (with `utf8Encode` as the platform's own encoder)

const utf8Encode = (text: string): Uint8Array => new TextEncoder().encode(text);

export function packGames(games: ReadonlyArray<StoredGame>): string {
  const out: number[] = [];
  writeVarint(out, games.length);
  for (const game of games) {
    writeVarint(out, game.id);
    writeString(out, game.title);
    // Absent and empty are the same thing for these two; `""` reads back as absent, which
    // is what `StoredGame`'s optional fields mean.
    writeString(out, game.cloneOf ?? "");
    writeString(out, game.setName ?? "");
    writeString(out, game.status ?? "");
    writeVarint(out, game.parts.length);
    const lowerTitle = game.title.toLowerCase();
    for (const part of game.parts) {
      const romIsTitle = part.rom === lowerTitle;
      out.push(romIsTitle ? 1 : 0);
      if (!romIsTitle) writeString(out, part.rom);
      // size + 1, so 0 is an unambiguous "unknown" and every other value survives.
      writeVarint(out, part.size === null ? 0 : part.size + 1);
      writeDigest(out, part.sha1, 20);
      writeDigest(out, part.crc32, 4);
      writeString(out, part.region);
      writeString(out, part.revision);
      writeString(out, part.status ?? "");
    }
  }
  return "gp2:" + base64Encode(Uint8Array.from(out));
}

function writeVarint(out: number[], value: number): void {
  if (!Number.isFinite(value) || value < 0) throw new Error(`cannot pack ${value} as a number`);
  let rest = Math.floor(value);
  while (rest >= 0x80) {
    out.push((rest % 0x80) | 0x80);
    rest = Math.floor(rest / 0x80);
  }
  out.push(rest);
}

function writeString(out: number[], text: string): void {
  const encoded = utf8Encode(text);
  writeVarint(out, encoded.length);
  for (const byte of encoded) out.push(byte);
}

/**
 * A digest as raw bytes when it is a hex string of the expected width, else as text.
 *
 * The `kind` byte keeps this lossless: a digest that is not valid hex, or not the width the
 * field expects, is written as a string and reads back exactly. An empty digest costs one
 * byte, which is the case that matters — most records have no CRC32.
 */
function writeDigest(out: number[], value: string, bytesPerDigest: number): void {
  if (value === "") {
    out.push(0);
    return;
  }
  if (value.length === bytesPerDigest * 2 && /^[0-9a-f]+$/.test(value)) {
    out.push(1);
    for (let i = 0; i < bytesPerDigest; i += 1) out.push(Number.parseInt(value.slice(i * 2, i * 2 + 2), 16));
    return;
  }
  out.push(2);
  writeString(out, value);
}

// ---------------------------------------------------------------------------------------------
// bytes.ts

const B64_CODES: readonly number[] = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/", (char) => char.charCodeAt(0));

export function base64Encode(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  // **Encoded in blocks and joined once.** Appending to one string — a character at a time, or in
  // 8 KiB pieces before `btoa` — copies the whole string on every append under QuickJS, which is
  // quadratic: measured live, writing one LaunchBox platform blob took minutes. Each block here is
  // a fixed-size string made in one `fromCharCode.apply`, and the blocks are joined at the end.
  const BLOCK = 3 * 4096; // a multiple of three, so only the last block carries padding
  const pieces: string[] = [];
  const codes = new Array<number>(4 * 4096);
  for (let at = 0; at < bytes.length; at += BLOCK) {
    const end = Math.min(at + BLOCK, bytes.length);
    let n = 0;
    for (let i = at; i < end; i += 3) {
      const a = bytes[i]!;
      const hasB = i + 1 < end;
      const hasC = i + 2 < end;
      const b = hasB ? bytes[i + 1]! : 0;
      const c = hasC ? bytes[i + 2]! : 0;
      codes[n++] = B64_CODES[a >> 2]!;
      codes[n++] = B64_CODES[((a & 3) << 4) | (b >> 4)]!;
      codes[n++] = hasB ? B64_CODES[((b & 15) << 2) | (c >> 6)]! : 61; // '='
      codes[n++] = hasC ? B64_CODES[c & 63]! : 61;
    }
    pieces.push(String.fromCharCode.apply(null, n === codes.length ? codes : codes.slice(0, n)));
  }
  return pieces.join("");
}

// ---------------------------------------------------------------------------------------------
// zip-layout.ts

const DESCRIPTOR_EXTENSIONS = new Set(["cue", "gdi", "ccd", "mds"]);
const COMPANION_EXTENSIONS = new Set(["bin", "raw", "img", "sub", "mdf", "wav", "ogg", "flac", "mp3"]);
const DISC_TAG = /\((?:disc|disk|cd|disque)(?:\s*([0-9]+)[a-z]?|\s+([a-z]))(?:\s+of\s+[0-9]+)?\)/i;

function extensionOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot >= 0 ? name.slice(dot + 1).toLowerCase() : "";
}

function zipDiscNumber(name: string): number | null {
  const match = DISC_TAG.exec(name);
  if (!match) return null;
  if (match[1] !== undefined) return Number(match[1]);
  return match[2]!.toLowerCase().charCodeAt(0) - 96;
}

export function playlistFiles(names: ReadonlyArray<string>): string[] {
  let discs = names.filter((name) => extensionOf(name) !== "m3u");
  if (discs.some((name) => DESCRIPTOR_EXTENSIONS.has(extensionOf(name)))) {
    discs = discs.filter((name) => !COMPANION_EXTENSIONS.has(extensionOf(name)));
  }
  return [...discs].sort((a, b) => {
    const na = zipDiscNumber(a);
    const nb = zipDiscNumber(b);
    if ((na === null) !== (nb === null)) return na === null ? 1 : -1;
    if (na !== nb) return (na ?? 0) - (nb ?? 0);
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

export function setParts(setName: string, files: ReadonlyArray<SetFile>): SetPart[] | null {
  if (files.length < 2) return null;
  const layout = setLayout(
    setName,
    files.map((file) => ({ name: file.rom, size: file.size, crc32: file.crc32 })),
  );
  if (layout === null) return null;
  let run = 0;
  const parts: SetPart[] = layout.segments.map((segment) =>
    segment.kind === "file" ? { ...files[segment.index]! } : { size: segment.bytes.length, zip: run++ },
  );
  return fitsHints(parts) ? parts : null;
}

function fitsHints(parts: ReadonlyArray<unknown>): boolean {
  return utf8Encode(JSON.stringify(parts)).length <= SET_PARTS_BUDGET_BYTES;
}

// ---------------------------------------------------------------------------------------------
// reader.ts

const ATTR_RE = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;

function parseAttrs(body: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  for (const match of body.matchAll(ATTR_RE)) {
    const name = (match[1] ?? "").toLowerCase();
    if (!name) continue;
    // Only the first value for a duplicated attribute: XML forbids the repeat,
    // and picking the last would make the outcome depend on ordering.
    if (name in attrs) continue;
    attrs[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attrs;
}

/**
 * A push-based XML scanner: feed chunks, receive start/end/text events.
 *
 * Comments, processing instructions and the DOCTYPE are skipped. A real softlist
 * opens with a licence comment that can run to kilobytes, so a naive "find the
 * next '<'" reader stalls there; this one consumes them whole.
 */
export class XmlScanner {
  private buffer = "";
  private readonly onEvent: (event: XmlEvent) => void;

  constructor(onEvent: (event: XmlEvent) => void) {
    this.onEvent = onEvent;
  }

  push(chunk: string): void {
    this.buffer += chunk;
    this.drain(false);
  }

  finish(): void {
    this.drain(true);
    if (this.buffer.trim()) {
      throw new Error(`unparsed XML left over: ${JSON.stringify(this.buffer.slice(0, 60))}`);
    }
    this.buffer = "";
  }

  private drain(final: boolean): void {
    let start = 0;
    for (;;) {
      const lt = this.buffer.indexOf("<", start);
      if (lt < 0) {
        const text = this.buffer.slice(start);
        // Text can be emitted immediately: nothing after it can retroactively
        // join it, because markup begins with '<' and a chunk boundary cannot
        // sit inside that character.
        if (text) this.onEvent({ kind: "text", text: decodeEntities(text) });
        this.buffer = "";
        return;
      }
      if (lt > start) {
        this.onEvent({ kind: "text", text: decodeEntities(this.buffer.slice(start, lt)) });
      }

      const rest = this.buffer.slice(lt);
      const consumed = this.consumeMarkup(rest, final);
      if (consumed === 0) {
        // Incomplete markup: keep from '<' and wait for the next chunk.
        this.buffer = rest;
        return;
      }
      start = lt + consumed;
    }
  }

  /** Consume one markup construct at the head of `text`; 0 means "need more". */
  private consumeMarkup(text: string, final: boolean): number {
    if (text.startsWith("<!--")) {
      const end = text.indexOf("-->");
      if (end < 0) return this.needMore(final, "unterminated comment");
      return end + 3;
    }
    if (text.startsWith("<?")) {
      const end = text.indexOf("?>");
      if (end < 0) return this.needMore(final, "unterminated processing instruction");
      return end + 2;
    }
    if (text.startsWith("<!")) {
      // DOCTYPE, including an internal subset. DATs that carry one are rare, but
      // a real softlist declares a SYSTEM DTD, so this must not swallow the file.
      const bracket = text.indexOf("[");
      const gt = text.indexOf(">");
      if (bracket >= 0 && (gt < 0 || bracket < gt)) {
        const close = text.indexOf("]");
        if (close < 0) return this.needMore(final, "unterminated DOCTYPE subset");
        const after = text.indexOf(">", close);
        if (after < 0) return this.needMore(final, "unterminated DOCTYPE");
        return after + 1;
      }
      if (gt < 0) return this.needMore(final, "unterminated declaration");
      return gt + 1;
    }

    const gt = findTagEnd(text);
    if (gt < 0) return this.needMore(final, "unterminated tag");
    const inner = text.slice(1, gt);

    if (inner.startsWith("/")) {
      const name = localName(inner.slice(1));
      this.onEvent({ kind: "end", name });
      return gt + 1;
    }

    const selfClosing = inner.endsWith("/");
    const body = selfClosing ? inner.slice(0, -1) : inner;
    const nameMatch = /^([^\s/>]+)/.exec(body);
    if (!nameMatch) return this.needMore(final, "tag without a name");
    const rawName = nameMatch[1] ?? "";
    const name = localName(rawName);
    this.onEvent({
      kind: "start",
      name,
      attrs: parseAttrs(body.slice(rawName.length)),
      selfClosing,
    });
    return gt + 1;
  }

  private needMore(final: boolean, reason: string): number {
    if (final) throw new Error(`malformed XML: ${reason}`);
    return 0;
  }
}

/** Tag name without its namespace prefix, lower-cased. */
function localName(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const colon = trimmed.lastIndexOf(":");
  return colon >= 0 ? trimmed.slice(colon + 1) : trimmed;
}

/**
 * The index of the `>` that closes a tag, skipping quoted attribute values.
 *
 * A bare `indexOf(">")` breaks on `name="A &gt; B"`, which No-Intro does publish.
 */
function findTagEnd(text: string): number {
  let quote: string | null = null;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (quote) {
      if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (char === ">") return i;
  }
  return -1;
}

