// DAT parsing: Logiqx, clrmamepro and MAME software lists, and archive.org's file list of an item.
//
// The three dialects are the ones in circulation (see `docs/dat.md`), and this
// module mirrors `providers/dat.py` deliberately — same normalisation, same
// refusals, same treatment of a missing size. Two implementations of the parse
// rules are a liability, so any change here has a matching change there.
//
// What it refuses, and why it matters:
//
//   * a ZIP or gzip container, which is not a DAT. A Hasheous download is a ZIP
//     of per-game JSON; parsed as text it produces garbage instead of a message.
//   * an HTML error page, which parses to zero records and looks like an empty
//     platform.
//   * a record with neither a checksum nor a size, which carries no identity.
//
// A record with a checksum and no size is kept, with the size recorded as
// unknown. No-Intro and Redump both publish sets like that, and discarding them
// would discard the set.

import type { ReleaseKind } from "./release-kinds.ts";
import { CpTokenizer, XmlScanner, toChunks, type TextChunks } from "./reader.ts";
import type { Authority } from "./merge.ts";

/** A file is a DAT this reader cannot parse, and says which kind it found. */
export class DatFormatError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DatFormatError";
  }
}

/** Statuses that may be trusted for serving. No-Intro omits the status when good. */
const ACCEPTED_STATUS = new Set(["", "verified", "good"]);

const HEX_LENGTHS = { crc32: 8, md5: 32, sha1: 40 } as const;

export interface DatRecord {
  gameName: string;
  romName: string;
  /**
   * Other trusted sources' SHA-1s for the same file (same name and size), when they differ from
   * {@link sha1}. Redump and No-Intro list some discs with other checksums (Soulcalibur - Broken
   * Destiny (USA): Redump `77273152…`, No-Intro `dc5ee536…`); both are good dumps, so a copy matching
   * either verifies. Absent when every source agrees, as on almost every file.
   */
  altSha1?: string[];
  /**
   * The set's parent, when the DAT publishes one.
   *
   * **MAME softlists carry this and No-Intro/Redump do not.** Measured on `gameboy.xml` at
   * `mame0289`: 620 of 1,743 `<software>` elements have `cloneof`, and it is exactly the region
   * grouping 1G1R needs — `addfamj` (Japan) and `addfamu` (USA) are both `cloneof="addfam"`.
   * That is authoritative where our title parsing is a heuristic, so it is carried through to the
   * published selection rather than discarded. Absent on a Hasheous dump and on a No-Intro DAT.
   */
  cloneOf?: string;
  /**
   * The set's own name in the DAT (`<software name=…>`), as opposed to the description.
   *
   * **Needed to make `cloneOf` usable.** A clone names its parent by *set name* (`cloneof="addfam"`),
   * while the parent row's title is a description ("The Addams Family (USA)"), so without this the
   * parent and its clones have nothing in common to group on. Absent outside MAME-style sets.
   */
  setName?: string;
  /** Declared size, or null when the DAT published none. */
  size: number | null;
  /** Lower-case hex, or "" when absent or malformed. */
  crc32: string;
  md5: string;
  sha1: string;
  status: string;
  /** False for a dump the DAT itself marks as bad. Recorded, never served. */
  acceptable: boolean;
  /**
   * Who named this record, when its source mixes authorities (a Hasheous dump): read by the merge
   * (`sources/merge.ts`) and never stored.
   */
  authority?: Authority;
  /**
   * The kind of release beyond a plain game (`release-kinds.ts`), set by the import; absent for a plain
   * game. Every kind is imported and stored, and the owner's choice acts at publish (ADR-0076).
   */
  kind?: ReleaseKind;
  /**
   * A `<disk>`'s SHA-1, read only when the caller asks (`DatParseOptions.disks`): the SHA-1 a CHD's
   * header holds for its contents, which no file has (see the `disk` case below). Such a record has no
   * checksum of a file, and the caller must join it to the CHD's own file before it is stored
   * (`enroms-disc-files.ts`).
   */
  chdSha1?: string;
}

export interface DatHeader {
  name: string;
  version: string;
  date: string;
}

export interface DatParseOptions {
  onRecord: (record: DatRecord) => void;
  /**
   * Read each `<disk>` as a record of its own: the disk is its own game (named as the disk), its file
   * `<name>.chd`, its only checksum {@link DatRecord.chdSha1}. En-ROMs files its disc games this way,
   * every disc under one `Discs` machine. Left out otherwise.
   */
  disks?: boolean;
  onHeader?: (header: DatHeader) => void;
}

export interface DatParse {
  header: DatHeader;
  records: number;
  rejected: number;
}

function normalizeHex(value: string | undefined, kind: keyof typeof HEX_LENGTHS): string {
  const cleaned = (value ?? "").trim().toLowerCase();
  if (cleaned.length !== HEX_LENGTHS[kind]) return "";
  return /^[0-9a-f]+$/.test(cleaned) ? cleaned : "";
}

/** Decimal, or `0x` hex as MAME writes some sizes. Anything else is unknown. */
export function parseSize(value: string | undefined): number | null {
  const text = (value ?? "").trim();
  if (!text) return null;
  if (/^0x[0-9a-f]+$/i.test(text)) {
    const hex = Number.parseInt(text.slice(2), 16);
    return Number.isFinite(hex) ? hex : null;
  }
  if (!/^[0-9]+$/.test(text)) return null;
  const parsed = Number.parseInt(text, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * One record from one `<rom>`/`<disk>` element, or null when it carries no
 * identity at all.
 */
export function recordFrom(
  gameName: string,
  romName: string,
  attrs: Record<string, string>,
  inheritedStatus: string,
  cloneOf = "",
  setName = "",
): DatRecord | null {
  const size = parseSize(attrs.size);
  const crc32 = normalizeHex(attrs.crc, "crc32");
  const md5 = normalizeHex(attrs.md5, "md5");
  const sha1 = normalizeHex(attrs.sha1, "sha1");
  if (size === null && !crc32 && !md5 && !sha1) return null;
  const status = (attrs.status ?? inheritedStatus).trim();
  return {
    gameName: gameName.trim(),
    romName: romName.trim(),
    // Omitted rather than empty, so `cloneOf !== undefined` reads as "the DAT said this is a
    // clone" and a plain record cannot be mistaken for one.
    ...(cloneOf.trim() !== "" ? { cloneOf: cloneOf.trim() } : {}),
    ...(setName.trim() !== "" ? { setName: setName.trim() } : {}),
    size,
    crc32,
    md5,
    sha1,
    status,
    acceptable: ACCEPTED_STATUS.has(status.toLowerCase()),
  };
}

const ZIP_MAGIC = ["PK\u0003\u0004", "PK\u0005\u0006", "PK\u0007\u0008"];
const GZIP_MAGIC = "\u001f\u008b";

function lookAhead(chunk: string): { kind: "xml" | "cp" } {
  const head = chunk.replace(/^\uFEFF/, "").trimStart();
  if (ZIP_MAGIC.some((magic) => head.startsWith(magic))) {
    throw new DatFormatError(
      "the file is a ZIP archive, not a DAT. The dump may ship a DAT inside it: extract that and ingest the result.",
    );
  }
  if (head.startsWith(GZIP_MAGIC)) {
    throw new DatFormatError("the file is gzip-compressed, not a DAT. Decompress it first.");
  }
  return head.startsWith("<") ? { kind: "xml" } : { kind: "cp" };
}

/**
 * Parse a DAT in any of the three dialects.
 *
 * `onRecord` is synchronous and called as records stream, so the caller batches
 * rather than accumulating: a 200k-record platform held as objects is the
 * memory fault this module exists to avoid.
 */
export async function parseDat(
  input: TextChunks,
  options: DatParseOptions,
  fallbackName = "",
): Promise<DatParse> {
  const chunks = toChunks(input);
  const first = await chunks.next();
  if (first.done) throw new DatFormatError("the file is empty");

  const detected = lookAhead(first.value);
  const replay = async function* () {
    yield first.value;
    for await (const chunk of chunks) yield chunk;
  };

  const state: ParseState = {
    header: { name: fallbackName, version: "", date: "" },
    records: 0,
    rejected: 0,
    options,
  };
  if (detected.kind === "xml") await parseXml(replay(), state);
  else await parseClrmamepro(replay(), state);

  if (state.records === 0) {
    throw new DatFormatError(
      "no records with a checksum or size were found; this is not a DAT, or it is an empty one",
    );
  }
  options.onHeader?.(state.header);
  return { header: state.header, records: state.records, rejected: state.rejected };
}

interface ParseState {
  header: DatHeader;
  records: number;
  rejected: number;
  options: DatParseOptions;
}

function emit(state: ParseState, record: DatRecord | null): void {
  if (!record) return;
  state.records += 1;
  if (!record.acceptable) state.rejected += 1;
  state.options.onRecord(record);
}

/** A digest or size of a `<file>` in archive.org's file list, kept as `recordFrom`'s attribute names. */
const FILE_FIELDS: Record<string, string> = { size: "size", crc32: "crc", md5: "md5", sha1: "sha1" };

/**
 * Logiqx and MAME software lists, which differ only in the element names, and archive.org's file list
 * of an item (`<item>_files.xml`, the `files` source format).
 *
 * **A file list is one record per file**, named by its path in both `gameName` and `romName`: its
 * `<file name>` carries the path and its digests are child elements (`<size>`, `<crc32>`, `<md5>`,
 * `<sha1>`), as archive.org computed them. Which of an item's files are games, and what each is
 * called, is the caller's (`sources/item-files.ts`).
 */
async function parseXml(input: AsyncIterable<string>, state: ParseState): Promise<void> {
  let mode: "logiqx" | "softlist" | "files" | null = null;
  let capture: "headerName" | "headerVersion" | "headerDate" | "description" | "fileField" | null = null;
  /** The `<file>` being read in a file list, and the digests read so far. */
  let file: { name: string; fields: Record<string, string> } | null = null;
  let fileField = "";
  let captured = "";
  let inHeader = false;
  let gameName = "";
  let description = "";
  let softwareName = "";
  /** The current set's `cloneof`, which is the region grouping when a DAT publishes one. */
  let softwareCloneOf = "";
  let gameCloneOf = "";
  // A game's roms can precede its description in theory; the Python reader uses
  // whatever name it has at the time, and matching that keeps the two identical.
  let pending: DatRecord[] = [];
  let gameStatus = "";

  const scanner = new XmlScanner((event) => {
    if (event.kind === "text") {
      if (capture) captured += event.text;
      return;
    }
    if (event.kind === "start" && mode === null) {
      mode = event.name === "softwarelist" ? "softlist" : event.name === "files" ? "files" : "logiqx";
      if (event.name === "html") {
        throw new DatFormatError(
          "the document is HTML, not a DAT: the download served a web page, most likely an error page.",
        );
      }
      // A software list carries its identity on the root element and has no
      // `<header>`, so without this its records would be keyed by the file name.
      if (event.name === "softwarelist") {
        state.header.name = (event.attrs.description || event.attrs.name || state.header.name).trim();
        state.header.version = (event.attrs.version ?? state.header.version).trim();
      }
      return;
    }

    if (mode === "files") {
      if (event.kind === "start" && event.name === "file") {
        file = { name: event.attrs.name ?? "", fields: {} };
      } else if (event.kind === "start" && file !== null && FILE_FIELDS[event.name] !== undefined) {
        capture = "fileField";
        captured = "";
        fileField = FILE_FIELDS[event.name]!;
      } else if (event.kind === "end" && capture === "fileField") {
        if (file !== null) file.fields[fileField] = captured.trim();
        capture = null;
        captured = "";
      } else if (event.kind === "end" && event.name === "file" && file !== null) {
        emit(state, recordFrom(file.name, file.name, file.fields, ""));
        file = null;
      }
      return;
    }

    if (event.kind === "start") {
      switch (event.name) {
        case "header":
          inHeader = true;
          break;
        case "name":
          capture = inHeader ? "headerName" : null;
          break;
        case "version":
          capture = inHeader ? "headerVersion" : null;
          break;
        case "date":
          capture = inHeader ? "headerDate" : null;
          break;
        case "software":
          softwareName = event.attrs.name ?? "";
          // MAME softlists carry the parent here, on the *set*, not the rom.
          softwareCloneOf = (event.attrs.cloneof ?? "").trim();
          description = "";
          break;
        case "game":
        case "machine":
          gameName = event.attrs.name ?? "";
          gameStatus = (event.attrs.status ?? "").trim();
          gameCloneOf = (event.attrs.cloneof ?? "").trim();
          description = "";
          pending = [];
          break;
        case "description":
          capture = "description";
          break;
        case "disk":
          // **A `<disk>` is a CHD, and its SHA-1 is not any file's.** MAME hashes a CHD's contents
          // in its own format, so no `.bin`, `.cue`, `.iso` or even `.chd` file ever has that hash.
          // Read as a file, it made every disc game unverifiable: measured live, a 3DO game found its
          // own Redump `.bin` on archive.org and was compared against the CHD's SHA-1.
          // Disc platforms come from Hasheous's Redump records instead
          // (ADR-0018); a software list's disks are left out rather than given a false identity.
          // A caller that joins the CHD to its file reads it apart (`disks`), with no file checksum.
          if (state.options.disks === true && mode === "logiqx") {
            const name = (event.attrs.name ?? "").trim();
            const chdSha1 = normalizeHex(event.attrs.sha1, "sha1");
            const status = (event.attrs.status ?? gameStatus).trim();
            if (name !== "" && chdSha1 !== "") {
              pending.push({ gameName: name, romName: `${name}.chd`, size: null, crc32: "", md5: "", sha1: "", chdSha1, status, acceptable: ACCEPTED_STATUS.has(status.toLowerCase()) });
            }
          }
          break;
        case "rom": {
          const owner =
            mode === "softlist"
              ? description || softwareName
              : description || gameName;
          const attrs = { ...event.attrs };
          // **A nameless `<rom>` with no checksum is not a file.** MAME writes one to say where
          // more of the previous file loads (`loadflag="continue"`, `"fill"`, `"reload"`); read as a
          // file it took the software's name and no checksum, and a set holding one could not be
          // laid out as a ZIP. Measured on the published catalogue (2026-11-28): 88 sets, 63 of
          // them arcade (`neogeo.xml`: `<rom size="0x100000" offset="0x400000" loadflag="continue" />`).
          if (mode === "softlist" && !attrs.name && !attrs.crc && !attrs.sha1) break;
          // MAME omits `name` on some entries and relies on the software's name.
          if (mode === "softlist" && !attrs.name) attrs.name = softwareName;
          if (mode === "softlist") attrs.name = attrs.name || softwareName;
          const parent = mode === "softlist" ? softwareCloneOf : gameCloneOf;
          // A softlist set is named by `<software name>`; a Logiqx `<game name>` is already the
          // set name and `gameName` carries it.
          const setName = mode === "softlist" ? softwareName : gameName;
          const record = recordFrom(owner, attrs.name ?? "", attrs, gameStatus, parent, setName);
          if (mode === "softlist") emit(state, record);
          else if (record) pending.push(record);
          break;
        }
        default:
          break;
      }
      return;
    }

    // end
    switch (event.name) {
      case "header":
        inHeader = false;
        break;
      case "name":
        if (capture === "headerName") state.header.name = captured.trim() || state.header.name;
        if (capture === "headerName") captured = "";
        capture = null;
        break;
      case "version":
        if (capture === "headerVersion") state.header.version = captured.trim();
        if (capture === "headerVersion") captured = "";
        capture = null;
        break;
      case "date":
        if (capture === "headerDate") state.header.date = captured.trim();
        if (capture === "headerDate") captured = "";
        capture = null;
        break;
      case "description":
        if (capture === "description") description = captured.trim();
        if (capture === "description") captured = "";
        capture = null;
        break;
      case "game":
      case "machine": {
        // Emit now so the description seen at the end can name the records when
        // the game carried none of its own.
        const owner = description || gameName;
        for (const record of pending) {
          emit(state, record.gameName ? record : { ...record, gameName: owner });
        }
        pending = [];
        break;
      }
      default:
        break;
    }
  });

  for await (const chunk of input) scanner.push(chunk);
  scanner.finish();
  if (!mode) throw new DatFormatError("no document element: this is not XML");
}

/** The clrmamepro dialect: `key value` pairs and `name ( ... )` blocks. */
async function parseClrmamepro(
  input: AsyncIterable<string>,
  state: ParseState,
): Promise<void> {
  type Frame = {
    kind: string;
    fields: Record<string, string>;
    roms: Record<string, string>[];
    pendingKey: string | null;
  };
  const stack: Frame[] = [{ kind: "root", fields: {}, roms: [], pendingKey: null }];
  let depth = 0;

  const top = () => stack[stack.length - 1] ?? stack[0]!;
  // Real sets nest two or three levels. Binary that tokenises into parentheses
  // recurses until the interpreter gives out, which is why this is bounded.
  const MAX_DEPTH = 32;

  const tokenizer = new CpTokenizer((token) => {
    const frame = top();
    if (token.kind === "word") {
      if (frame.pendingKey === null) {
        frame.pendingKey = token.value;
      } else {
        frame.fields[frame.pendingKey] = token.value;
        frame.pendingKey = null;
      }
      return;
    }
    if (token.kind === "open") {
      const kind = (frame.pendingKey ?? "").toLowerCase();
      frame.pendingKey = null;
      depth += 1;
      if (depth > MAX_DEPTH) {
        throw new DatFormatError(
          `clrmamepro nesting deeper than ${MAX_DEPTH} levels: this is not a clrmamepro DAT`,
        );
      }
      stack.push({ kind, fields: {}, roms: [], pendingKey: null });
      return;
    }
    // close
    if (stack.length === 1) return;
    const closed = stack.pop()!;
    depth -= 1;
    if (closed.kind === "rom" || closed.kind === "disk") {
      top().roms.push(closed.fields);
      return;
    }
    if (closed.kind === "clrmamepro" || closed.kind === "header") {
      state.header = {
        name: (closed.fields.name ?? state.header.name).trim(),
        version: (closed.fields.version ?? "").trim(),
        date: (closed.fields.date ?? closed.fields.comment ?? "").trim(),
      };
      return;
    }
    if (closed.kind === "game" || closed.kind === "machine" || closed.kind === "resource") {
      const name = (closed.fields.name ?? closed.fields.description ?? "").trim();
      const status = (closed.fields.status ?? "").trim();
      for (const rom of closed.roms) {
        emit(state, recordFrom(name, rom.name ?? "", rom, status));
      }
    }
  });

  for await (const chunk of input) tokenizer.push(chunk);
  tokenizer.finish();
}
