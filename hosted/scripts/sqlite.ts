// A read-only SQLite table reader over random-access bytes.
//
// ## Why this exists
//
// OpenVGDB publishes one 42 MB `openvgdb.sqlite` inside an 8.7 MB release ZIP. It was written for the
// guest, which has no SQLite and no filesystem, so it reads rows from page-sized byte ranges; the
// catalogue build now reads OpenVGDB with it in Node (`scripts/catalogue-openvgdb.ts`, ADR-0081),
// handing it ranges of the unzipped bytes.
//
// ## API
//
//   const reader = await SqliteReader.open(source);
//   await reader.tables();                   // ["ROMs", "RELEASES", …]
//   await reader.columns("ROMs");            // names from the schema, in record order
//   await reader.each("ROMs", (row) => …);   // stream rows; returns the count
//   await reader.scan("ROMs");               // the same rows, collected
//
// A row maps each column name to a value: TEXT → string, INTEGER/REAL → number, NULL → null,
// BLOB → Uint8Array. An `INTEGER PRIMARY KEY` column resolves to the row's rowid, because SQLite
// stores NULL there in the record itself (OpenVGDB's `romID` is exactly that).
//
// ## What it deliberately does not do
//
// Index b-trees (`WITHOUT ROWID` tables), UTF-16 text encoding, and generated columns are
// rejected or unsupported rather than mis-read. None of them occur in OpenVGDB, and returning a
// shifted row silently is worse than refusing the file.
//
// ## Limits worth knowing
//
// Varints and 8-byte integers are held as `number`, which is exact to 2^53 — far past any rowid
// or size in a catalogue — and lossy beyond it. Page reads are cached LRU-style so a scan costs
// one host call per distinct page, not one per row.

import { utf8Decode } from "../src/sources/bytes.ts";

/** Where bytes come from: a half-open range of the database file. */
export type ByteSource = (offset: number, length: number) => Uint8Array | Promise<Uint8Array>;

/** One column value. `Uint8Array` is a BLOB; nothing else is a byte string. */
export type SqlValue = string | number | null | Uint8Array;

/** One row, keyed by the column names the schema declares. */
export type SqliteRow = Record<string, SqlValue>;

export class SqliteFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SqliteFileError";
  }
}

const MAGIC = [
  0x53, 0x51, 0x4c, 0x69, 0x74, 0x65, 0x20, 0x66, 0x6f, 0x72, 0x6d, 0x61, 0x74, 0x20, 0x33, 0x00,
] as const;

/** The 16-byte magic, checked separately so a download can be validated in one range read. */
export function looksLikeSqlite(header: Uint8Array): boolean {
  if (header.length < MAGIC.length) return false;
  for (let i = 0; i < MAGIC.length; i += 1) if (header[i] !== MAGIC[i]) return false;
  return true;
}

/**
 * `sqlite_master` has fixed, documented columns and no row of its own in itself, so these are
 * the one set of names that cannot come from the file.
 */
const MASTER_COLUMNS = ["type", "name", "tbl_name", "rootpage", "sql"] as const;

const CONSTRAINT_WORDS = new Set(["constraint", "primary", "unique", "check", "foreign"]);

/** Pages kept decoded. 128 × 4 KiB ≈ 0.5 MiB; a sequential scan mostly turns over one page. */
const DEFAULT_CACHE_PAGES = 128;

export interface SqliteReaderOptions {
  /** Pages to keep decoded. Lower it when a caller wants to bound memory tighter. */
  cachePages?: number;
}

interface LeafCell {
  rowid: number;
  payload: Uint8Array;
}

interface TableSchema {
  rootPage: number;
  columns: string[];
  /** Position of the `INTEGER PRIMARY KEY` alias, whose value is the rowid. */
  rowIdAlias: number | null;
}

function readExact(
  source: ByteSource,
  offset: number,
  length: number,
  what: string,
): Promise<Uint8Array> {
  return Promise.resolve(source(offset, length)).then((bytes) => {
    if (!(bytes instanceof Uint8Array)) {
      throw new SqliteFileError(`${what} came back as ${typeof bytes}, not bytes`);
    }
    if (bytes.length !== length) {
      throw new SqliteFileError(
        `${what} is truncated: wanted ${length} bytes at offset ${offset}, got ${bytes.length}`,
      );
    }
    return bytes;
  });
}

function byteAt(bytes: Uint8Array, at: number): number {
  const value = bytes[at];
  if (value === undefined) throw new SqliteFileError(`a read ran past the end of a page at ${at}`);
  return value;
}

function be16(bytes: Uint8Array, at: number): number {
  return (byteAt(bytes, at) << 8) | byteAt(bytes, at + 1);
}

function be32(bytes: Uint8Array, at: number): number {
  return (
    ((byteAt(bytes, at) << 24) |
      (byteAt(bytes, at + 1) << 16) |
      (byteAt(bytes, at + 2) << 8) |
      byteAt(bytes, at + 3)) >>>
    0
  );
}

/**
 * SQLite's varint: up to eight 7-bit groups, then a ninth byte that contributes all eight bits.
 */
function varint(bytes: Uint8Array, at: number): [number, number] {
  let value = 0;
  for (let i = 0; i < 8; i += 1) {
    const byte = byteAt(bytes, at + i);
    value = value * 128 + (byte & 0x7f);
    if ((byte & 0x80) === 0) return [value, at + i + 1];
  }
  return [value * 256 + byteAt(bytes, at + 8), at + 9];
}

/**
 * How much of a payload lives on the leaf page, per the file-format rules; the rest is an
 * overflow chain linked by 4-byte page numbers.
 */
function localPayloadSize(payload: number, usable: number): number {
  const maxLocal = usable - 35;
  const minLocal = Math.floor(((usable - 12) * 32) / 255) - 23;
  if (payload <= maxLocal) return payload;
  const candidate = minLocal + ((payload - minLocal) % (usable - 4));
  return candidate <= maxLocal ? candidate : minLocal;
}

function readSigned(bytes: Uint8Array, at: number, width: number): number {
  if (width === 8) {
    // Two halves rather than a BigInt: exact below 2^53, which covers every id and size here.
    let high = 0;
    for (let i = 0; i < 4; i += 1) high = high * 256 + byteAt(bytes, at + i);
    if (high >= 0x80000000) high -= 0x100000000;
    let low = 0;
    for (let i = 4; i < 8; i += 1) low = low * 256 + byteAt(bytes, at + i);
    return high * 0x100000000 + low;
  }
  let value = 0;
  for (let i = 0; i < width; i += 1) value = value * 256 + byteAt(bytes, at + i);
  const sign = 2 ** (width * 8 - 1);
  return value >= sign ? value - 2 ** (width * 8) : value;
}

/** Decode one record value, returning the value and where the next one starts. */
function decodeValue(bytes: Uint8Array, at: number, serial: number): [SqlValue, number] {
  if (serial === 0) return [null, at];
  if (serial >= 1 && serial <= 6) {
    const widths = [0, 1, 2, 3, 4, 6, 8];
    const width = widths[serial]!;
    if (at + width > bytes.length) {
      throw new SqliteFileError(`a ${width}-byte integer runs past the end of the record`);
    }
    return [readSigned(bytes, at, width), at + width];
  }
  if (serial === 7) {
    if (at + 8 > bytes.length) throw new SqliteFileError("a REAL runs past the end of the record");
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return [view.getFloat64(at, false), at + 8];
  }
  if (serial === 8) return [0, at];
  if (serial === 9) return [1, at];
  if (serial === 10 || serial === 11) {
    throw new SqliteFileError(`serial type ${serial} is reserved and should not appear in a file`);
  }
  const size = (serial - 12) >>> 1;
  if (at + size > bytes.length) throw new SqliteFileError("a value runs past the end of the record");
  const raw = bytes.subarray(at, at + size);
  // Even serial types are BLOBs, odd ones TEXT (UTF-8 here; see the header note).
  return [serial % 2 === 0 ? raw : utf8Decode(raw), at + size];
}

/**
 * Column names and the rowid-alias position, from the `CREATE TABLE` text.
 *
 * SQLite stores no column list outside this SQL, so it has to be parsed. The subset understood
 * is every form OpenVGDB and any test fixture uses: quoted or bare names, table constraints, and
 * `INTEGER PRIMARY KEY` (whose stored value is NULL and must be replaced by the rowid).
 */
interface ParsedTable {
  columns: string[];
  rowIdAlias: number | null;
}

function columnParts(sql: string): string[] {
  const open = sql.indexOf("(");
  if (open < 0) return [];
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = open + 1;
  for (let i = open; i < sql.length; i += 1) {
    const char = sql[i]!;
    if (quote !== "") {
      if (char === quote) {
        // A doubled quote inside a quoted identifier is one literal quote, not the end.
        if (quote !== "]" && sql[i + 1] === quote) i += 1;
        else quote = "";
      }
      continue;
    }
    if (char === '"' || char === "'" || char === "`") {
      quote = char;
      continue;
    }
    if (char === "[") {
      quote = "]";
      continue;
    }
    if (char === "(") {
      depth += 1;
      if (depth === 1) start = i + 1;
      continue;
    }
    if (char === ")") {
      depth -= 1;
      if (depth === 0) {
        parts.push(sql.slice(start, i));
        return parts;
      }
      continue;
    }
    if (char === "," && depth === 1) {
      parts.push(sql.slice(start, i));
      start = i + 1;
    }
  }
  return parts;
}

function readColumnHead(part: string): { name: string; rest: string } {
  const first = part[0];
  if (first === '"' || first === "`" || first === "[") {
    const closer = first === "[" ? "]" : first;
    let name = "";
    for (let i = 1; i < part.length; i += 1) {
      const char = part[i]!;
      if (char === closer) {
        if (first !== "[" && part[i + 1] === closer) {
          name += char;
          i += 1;
          continue;
        }
        return { name, rest: part.slice(i + 1) };
      }
      name += char;
    }
    return { name, rest: "" };
  }
  const match = /^([^\s(]+)([\s\S]*)$/.exec(part);
  if (match === null) return { name: "", rest: "" };
  return { name: match[1]!, rest: match[2]! };
}

function isRowIdAlias(rest: string): boolean {
  const upper = rest.trim().toUpperCase();
  // The type must be exactly INTEGER: `INT PRIMARY KEY` and `INTEGER(8) PRIMARY KEY` are not
  // rowid aliases and SQLite really does store their values.
  if (!/^INTEGER(?=\s|$)/.test(upper)) return false;
  if (!/\bPRIMARY\s+KEY\b/.test(upper)) return false;
  return !/\bPRIMARY\s+KEY\s+DESC\b/.test(upper);
}

function parseTableSql(sql: string): ParsedTable {
  const columns: string[] = [];
  let rowIdAlias: number | null = null;
  for (const part of columnParts(sql)) {
    const trimmed = part.trim();
    if (trimmed === "") continue;
    const word = (/^[A-Za-z]+/.exec(trimmed)?.[0] ?? "").toLowerCase();
    if (CONSTRAINT_WORDS.has(word)) continue;
    const head = readColumnHead(trimmed);
    if (head.name === "") continue;
    if (rowIdAlias === null && isRowIdAlias(head.rest)) rowIdAlias = columns.length;
    columns.push(head.name);
  }
  return { columns, rowIdAlias };
}

function decodeRecord(
  payload: Uint8Array,
  columns: readonly string[],
  rowIdAlias: number | null,
  rowid: number,
): SqliteRow {
  const [headerSize, afterSize] = varint(payload, 0);
  if (headerSize > payload.length) {
    throw new SqliteFileError(
      `a record header claims ${headerSize} bytes but the record is ${payload.length}`,
    );
  }
  const serials: number[] = [];
  let at = afterSize;
  while (at < headerSize) {
    const [serial, next] = varint(payload, at);
    serials.push(serial);
    at = next;
  }
  if (serials.length > columns.length) {
    throw new SqliteFileError(
      `a record holds ${serials.length} values but the schema declares ${columns.length} columns`,
    );
  }
  const row: SqliteRow = {};
  let data = headerSize;
  for (let index = 0; index < serials.length; index += 1) {
    const [value, next] = decodeValue(payload, data, serials[index]!);
    data = next;
    const name = columns[index]!;
    const resolved = index === rowIdAlias ? rowid : value;
    // `__proto__` is a legal column name and an illegal assignment; define it instead.
    if (name === "__proto__") {
      Object.defineProperty(row, name, { value: resolved, enumerable: true });
    } else {
      row[name] = resolved;
    }
  }
  return row;
}

/** A TEXT column, or "" for NULL (the catalogue convention: absent is empty, not "undefined"). */
export function rowText(row: SqliteRow, column: string): string {
  const value = row[column];
  return typeof value === "string" ? value : "";
}

/** An INTEGER/REAL column, or null for NULL/non-numeric. */
export function rowNumber(row: SqliteRow, column: string): number | null {
  const value = row[column];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * A database opened over a `ByteSource`.
 *
 * Construct with `await SqliteReader.open(source)`; the constructor is private because opening
 * validates the header and nothing is usable before that succeeds.
 */
export class SqliteReader {
  readonly pageSize: number;
  readonly usableSize: number;
  /** Page count as the header records it; 0 for a file whose header does not know (WAL). */
  readonly pageCount: number;

  private readonly source: ByteSource;
  private readonly cacheLimit: number;
  private readonly cache = new Map<number, Uint8Array>();
  private schema: Promise<Map<string, TableSchema>> | null = null;

  private constructor(
    source: ByteSource,
    pageSize: number,
    usableSize: number,
    pageCount: number,
    cachePages: number,
  ) {
    this.source = source;
    this.pageSize = pageSize;
    this.usableSize = usableSize;
    this.pageCount = pageCount;
    this.cacheLimit = cachePages;
  }

  static async open(source: ByteSource, options: SqliteReaderOptions = {}): Promise<SqliteReader> {
    const header = await readExact(source, 0, 100, "the database header");
    if (!looksLikeSqlite(header)) {
      throw new SqliteFileError(
        'not a SQLite database: the header is not "SQLite format 3\\0"',
      );
    }
    let pageSize = be16(header, 16);
    // The format cannot express 65536 in two bytes and uses 1 instead.
    if (pageSize === 1) pageSize = 65536;
    if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0) {
      throw new SqliteFileError(`the header declares an impossible page size (${pageSize})`);
    }
    const usableSize = pageSize - byteAt(header, 20);
    if (usableSize < 480) {
      throw new SqliteFileError(`the header leaves only ${usableSize} usable bytes per page`);
    }
    const encoding = be32(header, 56);
    if (encoding === 2 || encoding === 3) {
      throw new SqliteFileError("the database uses UTF-16 text; this reader decodes UTF-8 only");
    }
    return new SqliteReader(
      source,
      pageSize,
      usableSize,
      be32(header, 28),
      options.cachePages ?? DEFAULT_CACHE_PAGES,
    );
  }

  /** The user tables the schema declares, in `sqlite_master` order. */
  async tables(): Promise<string[]> {
    return [...(await this.entries()).keys()];
  }

  /** The column names of one table, as its record stores them. */
  async columns(table: string): Promise<string[]> {
    return [...(await this.table(table)).columns];
  }

  /** Stream every row of one table. Returns how many were visited. */
  async each(table: string, visit: (row: SqliteRow) => void): Promise<number> {
    const schema = await this.table(table);
    let count = 0;
    await this.walk(schema.rootPage, (cell) => {
      visit(decodeRecord(cell.payload, schema.columns, schema.rowIdAlias, cell.rowid));
      count += 1;
    });
    return count;
  }

  /** Collect every row of one table. Prefer `each` for a large table. */
  async scan(table: string): Promise<SqliteRow[]> {
    const rows: SqliteRow[] = [];
    await this.each(table, (row) => rows.push(row));
    return rows;
  }

  private async table(name: string): Promise<TableSchema> {
    const entries = await this.entries();
    const exact = entries.get(name);
    if (exact !== undefined) return exact;
    // SQLite identifiers are case-insensitive; a caller naming `roms` should not have to care.
    const wanted = name.toLowerCase();
    for (const [key, value] of entries) if (key.toLowerCase() === wanted) return value;
    throw new SqliteFileError(`no such table: ${name}`);
  }

  private entries(): Promise<Map<string, TableSchema>> {
    if (this.schema === null) this.schema = this.loadSchema();
    return this.schema;
  }

  private async loadSchema(): Promise<Map<string, TableSchema>> {
    const out = new Map<string, TableSchema>();
    await this.walk(1, (cell) => {
      const row = decodeRecord(cell.payload, MASTER_COLUMNS, null, cell.rowid);
      if (rowText(row, "type") !== "table") return;
      const name = rowText(row, "name");
      // Internal tables (`sqlite_sequence` from AUTOINCREMENT) are not the caller's schema.
      if (name === "" || name.startsWith("sqlite_")) return;
      const rootPage = rowNumber(row, "rootpage");
      if (rootPage === null) return;
      const parsed = parseTableSql(rowText(row, "sql"));
      out.set(name, { rootPage, columns: parsed.columns, rowIdAlias: parsed.rowIdAlias });
    });
    return out;
  }

  private async page(number: number): Promise<Uint8Array> {
    const cached = this.cache.get(number);
    if (cached !== undefined) {
      // Re-insert so the oldest entry is the least recently used, not the first ever read.
      this.cache.delete(number);
      this.cache.set(number, cached);
      return cached;
    }
    if (!Number.isSafeInteger(number) || number < 1) {
      throw new SqliteFileError(`a b-tree pointed at page ${number}, which cannot exist`);
    }
    const bytes = await readExact(
      this.source,
      (number - 1) * this.pageSize,
      this.pageSize,
      `page ${number}`,
    );
    if (this.cache.size >= this.cacheLimit) {
      const oldest = this.cache.keys().next();
      if (oldest.done !== true) this.cache.delete(oldest.value);
    }
    this.cache.set(number, bytes);
    return bytes;
  }

  /**
   * Visit every cell of a table b-tree in rowid order.
   *
   * Depth is bounded rather than trusted: a corrupt child pointer that loops would otherwise
   * recurse until the guest stack dies, which is harder to diagnose than a named error.
   */
  private async walk(
    pageNumber: number,
    visit: (cell: LeafCell) => void,
    depth = 0,
  ): Promise<void> {
    if (depth > 64) {
      throw new SqliteFileError("the b-tree is deeper than 64 levels; the database is corrupt");
    }
    const page = await this.page(pageNumber);
    // Page 1 spends its first 100 bytes on the file header; the b-tree header follows it.
    const headerAt = pageNumber === 1 ? 100 : 0;
    const type = byteAt(page, headerAt);
    if (type === 0x05) {
      const cells = be16(page, headerAt + 3);
      for (let i = 0; i < cells; i += 1) {
        // Interior table cells begin with the left child page number.
        await this.walk(be32(page, be16(page, headerAt + 12 + i * 2)), visit, depth + 1);
      }
      await this.walk(be32(page, headerAt + 8), visit, depth + 1);
      return;
    }
    if (type === 0x02 || type === 0x0a) {
      throw new SqliteFileError(
        "the table is an index b-tree (WITHOUT ROWID), which this reader does not support",
      );
    }
    if (type !== 0x0d) {
      throw new SqliteFileError(`page ${pageNumber} has b-tree type ${type}, not a table page`);
    }
    const cells = be16(page, headerAt + 3);
    for (let i = 0; i < cells; i += 1) {
      const at = be16(page, headerAt + 8 + i * 2);
      const [size, afterSize] = varint(page, at);
      const [rowid, afterRowid] = varint(page, afterSize);
      visit({ rowid, payload: await this.payload(page, afterRowid, size) });
    }
  }

  /** A cell payload, stitched together from the leaf page and any overflow chain. */
  private async payload(page: Uint8Array, at: number, size: number): Promise<Uint8Array> {
    const local = localPayloadSize(size, this.usableSize);
    if (at + local > page.length) {
      throw new SqliteFileError("a cell payload runs past the end of its page");
    }
    const out = new Uint8Array(size);
    if (local > 0) out.set(page.subarray(at, at + local), 0);
    if (local >= size) return out;

    let copied = local;
    let next = be32(page, at + local);
    // One overflow page carries usableSize-4 bytes after its own pointer. The +1 bounds a
    // corrupt chain; a valid one needs exactly the pages the arithmetic says.
    const maximum = Math.ceil((size - local) / (this.usableSize - 4)) + 1;
    for (let seen = 0; copied < size && seen < maximum; seen += 1) {
      if (next === 0) {
        throw new SqliteFileError(
          `the overflow chain ended at ${copied} of ${size} payload bytes`,
        );
      }
      const overflow = await this.page(next);
      const take = Math.min(this.usableSize - 4, size - copied);
      out.set(overflow.subarray(4, 4 + take), copied);
      copied += take;
      next = be32(overflow, 0);
    }
    if (copied < size) {
      throw new SqliteFileError(
        `the overflow chain for a ${size}-byte payload is longer than the file`,
      );
    }
    return out;
  }
}
