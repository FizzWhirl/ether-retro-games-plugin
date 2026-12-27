// Repairing a disc's track sheet (`.cue`, `.gdi`) whose file names a collection changed.
//
// ## Why this exists
//
// A sheet names the track files beside it. Some archive.org collections rename files on upload:
// `rr-example-playstation-u` holds no file name with `&` in any of its 1,659 files, and Redump's
// `Spyro 2 - Ripto's Rage! & Crash Team Racing (USA) (Demo)` is there as
// `Spyro 2 - Ripto's Rage!   Crash Team Racing (USA).7z` (also `Fun   Learning`,
// `G. Darius   Devil Dice   …`). The tracks are renamed the same way, so the sheet inside was
// edited to name the renamed tracks: its bytes are not Redump's, and the catalogue's SHA-1 for it
// matches nothing — measured live, `prepare-item` verified both `.bin` tracks and then failed with
// "no member … matches sha1" on the `.cue`.
//
// ## What it does, and why it is safe
//
// Only the file-name token of each `FILE` line (a `.gdi` track line) is rewritten, to the names the
// DAT gives the game's other parts, matched by track number and then by position. Line endings are
// tried as found, then CRLF (what Redump's cues use), then LF. A rewrite is a *candidate* only: the
// caller accepts it when its size and SHA-1 are the catalogue's, so nothing unverified is served —
// a repair that guessed wrong simply matches nothing.

import { utf8Encode } from "./bytes.ts";
import { baseOf, extensionOf } from "./names.ts";

/** Extensions of a sheet this module knows how to rewrite. */
export function sheetKind(name: string): "cue" | "gdi" | null {
  const lower = name.toLowerCase();
  if (lower.endsWith(".cue")) return "cue";
  if (lower.endsWith(".gdi")) return "gdi";
  return null;
}

/** Sheets larger than this are not sheets; a cue of 99 tracks is a few KiB. */
export const SHEET_REPAIR_MAX_BYTES = 64 * 1024;

/** The track number a Redump name carries, `(Track 2)` or `(Track 02)`, or null. */
function trackOf(name: string): number | null {
  const match = /\(Track 0*(\d+)\)/i.exec(name);
  return match === null ? null : Number(match[1]);
}

/** One file-name token in a sheet: where it sits in the line, and what it says now. */
interface Slot {
  line: number;
  start: number;
  end: number;
  name: string;
  /** The track it holds, from the sheet itself (`TRACK nn` after a `FILE`, a `.gdi` line's first field). */
  track: number | null;
}

/** Bytes as a string of one char per byte, so string offsets are byte offsets. */
function latin1(bytes: Uint8Array): string {
  // One char at a time: a spread would be one call argument per byte (`guest-limits.ts`).
  let out = "";
  for (const byte of bytes) out += String.fromCharCode(byte);
  return out;
}

/** The sheet split into lines, each without its line ending. */
function splitLines(text: string): { lines: string[]; endings: string[] } {
  const lines: string[] = [];
  const endings: string[] = [];
  let at = 0;
  while (at < text.length) {
    const lf = text.indexOf("\n", at);
    if (lf < 0) {
      lines.push(text.slice(at));
      endings.push("");
      break;
    }
    const cr = lf > at && text[lf - 1] === "\r";
    lines.push(text.slice(at, cr ? lf - 1 : lf));
    endings.push(cr ? "\r\n" : "\n");
    at = lf + 1;
  }
  return { lines, endings };
}

function slotsOf(kind: "cue" | "gdi", lines: readonly string[]): Slot[] {
  const slots: Slot[] = [];
  if (kind === "cue") {
    for (let line = 0; line < lines.length; line += 1) {
      const text = lines[line]!;
      const track = /^\s*TRACK\s+0*(\d+)\b/i.exec(text);
      if (track !== null) {
        const last = slots[slots.length - 1];
        if (last !== undefined && last.track === null) last.track = Number(track[1]);
        continue;
      }
      const file = /^(\s*FILE\s+)("([^"]*)"|(\S+))(\s+\S+\s*)$/i.exec(text);
      if (file === null) continue;
      const start = file[1]!.length;
      slots.push({ line, start, end: start + file[2]!.length, name: file[3] ?? file[4]!, track: null });
    }
  } else {
    // `<track> <lba> <type> <sector size> <name> <offset>`; the name is quoted when it has spaces.
    for (let line = 0; line < lines.length; line += 1) {
      const text = lines[line]!;
      const match = /^(\s*(\d+)\s+\d+\s+\d+\s+\d+\s+)("([^"]*)"|(\S+))(\s+-?\d+\s*)$/.exec(text);
      if (match === null) continue;
      const start = match[1]!.length;
      slots.push({ line, start, end: start + match[3]!.length, name: match[4] ?? match[5]!, track: Number(match[2]) });
    }
  }
  return slots;
}

/**
 * The names each slot should carry, from the DAT's names for the game's other parts: by track
 * number when both sides carry one, otherwise by position among the parts of the same extension.
 * Null when the parts do not account for every slot.
 */
function targetNames(slots: readonly Slot[], siblings: readonly string[]): string[] | null {
  const tracks = siblings.filter((name) => sheetKind(name) === null).map(baseOf);
  if (tracks.length === 0 || slots.length === 0) return null;
  const out: string[] = [];
  for (let index = 0; index < slots.length; index += 1) {
    const slot = slots[index]!;
    const wantedTrack = trackOf(slot.name) ?? slot.track;
    const byTrack = wantedTrack === null ? [] : tracks.filter((name) => trackOf(name) === wantedTrack);
    if (byTrack.length === 1) {
      out.push(byTrack[0]!);
      continue;
    }
    // A single-track disc names its one file without `(Track n)`; so does any part list in DAT order.
    const sameExtension = tracks.filter((name) => extensionOf(name) === extensionOf(slot.name));
    const pool = sameExtension.length === slots.length ? sameExtension : tracks.length === slots.length ? tracks : null;
    if (pool === null) return null;
    out.push(pool[index]!);
  }
  return out;
}

/**
 * Candidate repairs of a sheet: its `FILE` names replaced by the DAT's, under each line-ending
 * convention. Empty when the sheet cannot be mapped onto the parts. The caller decides by digest.
 */
export function repairSheet(name: string, bytes: Uint8Array, siblings: readonly string[]): Uint8Array[] {
  const kind = sheetKind(name);
  if (kind === null || bytes.length > SHEET_REPAIR_MAX_BYTES) return [];
  const { lines, endings } = splitLines(latin1(bytes));
  const slots = slotsOf(kind, lines);
  const names = targetNames(slots, siblings);
  if (names === null) return [];

  const quote = (target: string): string => (kind === "gdi" && !/\s/.test(target) ? target : `"${target}"`);
  // Each line as bytes: untouched lines keep their own bytes, a rewritten name is UTF-8 (the DAT's).
  const lineBytes: Uint8Array[] = lines.map((text) => latin1Bytes(text));
  slots.forEach((slot, index) => {
    const text = lines[slot.line]!;
    lineBytes[slot.line] = concat([
      latin1Bytes(text.slice(0, slot.start)),
      utf8Encode(quote(names[index]!)),
      latin1Bytes(text.slice(slot.end)),
    ]);
  });

  const variants: Uint8Array[] = [];
  const seen = new Set<string>();
  const finalEnding = endings[endings.length - 1] ?? "";
  for (const style of ["asFound", "\r\n", "\n"] as const) {
    const parts: Uint8Array[] = [];
    lineBytes.forEach((line, index) => {
      parts.push(line);
      const ending = endings[index]!;
      // The last line keeps whether it had an ending; only the kind of ending changes.
      const use = style === "asFound" || (index === lineBytes.length - 1 && finalEnding === "") ? ending : style;
      parts.push(latin1Bytes(use));
    });
    const out = concat(parts);
    const key = latin1(out);
    if (seen.has(key)) continue;
    seen.add(key);
    variants.push(out);
  }
  return variants;
}

function latin1Bytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) out[index] = text.charCodeAt(index) & 0xff;
  return out;
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
