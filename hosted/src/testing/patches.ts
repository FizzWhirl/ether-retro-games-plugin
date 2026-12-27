// BPS, UPS, IPS, VCDIFF and PPF patches written for tests: the patcher (`sources/patch.ts`) is checked against bytes a
// test makes, not against a fixture whose making nobody can repeat.

import { crc32 } from "../sources/crc32.ts";

/** A BPS or UPS number: seven bits a byte, the last byte's top bit set, each byte after the first offset by one. */
export function varint(value: number): number[] {
  const out: number[] = [];
  let data = value;
  for (;;) {
    const x = data % 128;
    data = Math.floor(data / 128);
    if (data === 0) {
      out.push(0x80 | x);
      return out;
    }
    out.push(x);
    data -= 1;
  }
}

/** Each list's numbers onto `out`, one at a time: a spread would be one call argument per number. */
function add(out: number[], ...lists: ArrayLike<number>[]): void {
  for (const list of lists) for (let i = 0; i < list.length; i += 1) out.push(list[i]!);
}

function crcBytes(bytes: Uint8Array | number[]): number[] {
  const value = Number.parseInt(crc32(bytes instanceof Uint8Array ? bytes : Uint8Array.from(bytes)), 16);
  return [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
}

/** One BPS action, as a test spells it. */
export type BpsAction =
  | { sourceRead: number }
  | { targetRead: Uint8Array }
  | { sourceCopy: number; offset: number }
  | { targetCopy: number; offset: number };

/** A BPS patch of these actions, its footer computed from `source` and `target`. */
export function bpsOf(source: Uint8Array, target: Uint8Array, actions: readonly BpsAction[], metadata = ""): Uint8Array {
  const out: number[] = [...new TextEncoder().encode("BPS1")];
  const meta = new TextEncoder().encode(metadata);
  add(out, varint(source.length), varint(target.length), varint(meta.length), meta);
  let sourceAt = 0;
  let targetAt = 0;
  const signed = (delta: number): number[] => varint(Math.abs(delta) * 2 + (delta < 0 ? 1 : 0));
  for (const action of actions) {
    if ("sourceRead" in action) add(out, varint((action.sourceRead - 1) * 4 + 0));
    else if ("targetRead" in action) add(out, varint((action.targetRead.length - 1) * 4 + 1), action.targetRead);
    else if ("sourceCopy" in action) {
      add(out, varint((action.sourceCopy - 1) * 4 + 2), signed(action.offset - sourceAt));
      sourceAt = action.offset + action.sourceCopy;
    } else {
      add(out, varint((action.targetCopy - 1) * 4 + 3), signed(action.offset - targetAt));
      targetAt = action.offset + action.targetCopy;
    }
  }
  add(out, crcBytes(source), crcBytes(target));
  add(out, crcBytes(out));
  return Uint8Array.from(out);
}

/** A plain BPS patch from `source` to `target`: what matches in place is read from the source, the rest written out. */
export function bpsPatch(source: Uint8Array, target: Uint8Array): Uint8Array {
  const actions: BpsAction[] = [];
  let at = 0;
  while (at < target.length) {
    let run = 0;
    while (at + run < target.length && at + run < source.length && source[at + run] === target[at + run]) run += 1;
    if (run > 0) {
      actions.push({ sourceRead: run });
      at += run;
      continue;
    }
    let differ = 0;
    while (at + differ < target.length && !(at + differ < source.length && source[at + differ] === target[at + differ])) differ += 1;
    actions.push({ targetRead: target.slice(at, at + differ) });
    at += differ;
  }
  return bpsOf(source, target, actions);
}

/** A UPS patch from `source` to `target`: each run of changed bytes, XORed with the source. */
export function upsPatch(source: Uint8Array, target: Uint8Array): Uint8Array {
  const out: number[] = [...new TextEncoder().encode("UPS1"), ...varint(source.length), ...varint(target.length)];
  const length = Math.max(source.length, target.length);
  const at = (bytes: Uint8Array, index: number): number => (index < bytes.length ? bytes[index]! : 0);
  let last = 0;
  let index = 0;
  while (index < length) {
    if (at(source, index) === at(target, index)) {
      index += 1;
      continue;
    }
    add(out, varint(index - last));
    while (index < length && at(source, index) !== at(target, index)) {
      out.push(at(source, index) ^ at(target, index));
      index += 1;
    }
    out.push(0);
    index += 1;
    last = index;
  }
  add(out, crcBytes(source), crcBytes(target));
  add(out, crcBytes(out));
  return Uint8Array.from(out);
}

/** One IPS record as a test spells it: bytes written at an offset, or one byte repeated. */
export type IpsRecord = { offset: number; bytes: Uint8Array } | { offset: number; fill: number; count: number };

/** An IPS patch of these records, with a truncation size after `EOF` when one is given. */
export function ipsOf(records: readonly IpsRecord[], truncate?: number): Uint8Array {
  const out: number[] = [...new TextEncoder().encode("PATCH")];
  const u24 = (value: number): number[] => [(value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
  const u16 = (value: number): number[] => [(value >>> 8) & 0xff, value & 0xff];
  for (const record of records) {
    add(out, u24(record.offset));
    if ("bytes" in record) add(out, u16(record.bytes.length), record.bytes);
    else add(out, u16(0), u16(record.count), [record.fill]);
  }
  add(out, new TextEncoder().encode("EOF"));
  if (truncate !== undefined) add(out, u24(truncate));
  return Uint8Array.from(out);
}

/** A VCDIFF integer: seven bits a byte, most significant first, every byte but the last with its top bit set. */
export function vcdiffInt(value: number): number[] {
  const out = [value % 128];
  let rest = Math.floor(value / 128);
  while (rest > 0) {
    out.unshift(0x80 | rest % 128);
    rest = Math.floor(rest / 128);
  }
  return out;
}

/**
 * One VCDIFF instruction as a test spells it: an add, a run, a copy of `size` bytes in an address
 * mode (0 self, 1 here, 2–5 near, 6–8 same) whose encoded address is `addr`, or a code of the default
 * table written as given (its sizes, data and addresses already in their sections' bytes).
 */
export type VcdiffOp =
  | { add: Uint8Array }
  | { run: number; byte: number }
  | { copy: number; mode: number; addr: number }
  | { code: number; inst: number[]; data: number[]; addr: number[] };

/** One window: where its source segment is (from the source file or the target made so far), its instructions and the bytes they make. */
export interface VcdiffWindow {
  segment?: { from: "source" | "target"; position: number; length: number };
  ops: readonly VcdiffOp[];
  target: Uint8Array;
  /** xdelta3's Adler-32 of the window's target, written when true. */
  adler?: boolean;
}

function adler32Bytes(bytes: Uint8Array): number[] {
  let a = 1;
  let b = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    a = (a + bytes[i]!) % 65521;
    b = (b + a) % 65521;
  }
  const value = ((b << 16) | a) >>> 0;
  return [(value >>> 24) & 0xff, (value >>> 16) & 0xff, (value >>> 8) & 0xff, value & 0xff];
}

/** A VCDIFF (xdelta3) patch of these windows, with header indicator `indicator` and its extras when given. */
export function vcdiffOf(windows: readonly VcdiffWindow[], header: { indicator?: number; extra?: number[] } = {}): Uint8Array {
  const out: number[] = [0xd6, 0xc3, 0xc4, 0x00, header.indicator ?? 0];
  add(out, header.extra ?? []);
  for (const window of windows) {
    const data: number[] = [];
    const inst: number[] = [];
    const addr: number[] = [];
    for (const op of window.ops) {
      if ("add" in op) {
        add(inst, [1], vcdiffInt(op.add.length));
        add(data, op.add);
      } else if ("run" in op) {
        add(inst, [0], vcdiffInt(op.run));
        data.push(op.byte);
      } else if ("copy" in op) {
        if (op.copy >= 4 && op.copy <= 18) inst.push(19 + 16 * op.mode + op.copy - 3);
        else add(inst, [19 + 16 * op.mode], vcdiffInt(op.copy));
        if (op.mode >= 6) addr.push(op.addr);
        else add(addr, vcdiffInt(op.addr));
      } else {
        add(inst, [op.code], op.inst);
        add(data, op.data);
        add(addr, op.addr);
      }
    }
    const indicator = (window.segment === undefined ? 0 : window.segment.from === "source" ? 1 : 2) | (window.adler === true ? 4 : 0);
    const body: number[] = [];
    add(body, vcdiffInt(window.target.length), [0], vcdiffInt(data.length), vcdiffInt(inst.length), vcdiffInt(addr.length));
    if (window.adler === true) add(body, adler32Bytes(window.target));
    add(body, data, inst, addr);
    out.push(indicator);
    if (window.segment !== undefined) add(out, vcdiffInt(window.segment.length), vcdiffInt(window.segment.position));
    add(out, vcdiffInt(body.length), body);
  }
  return Uint8Array.from(out);
}

/** One PPF record: bytes written at an offset. */
export interface PpfRecord {
  offset: number;
  bytes: Uint8Array;
}

/** A PPF patch of version 1, 2 or 3 of these records; a PPF2 names `sourceSize`, a PPF3 may carry undo bytes and a FILE_ID.DIZ. */
export function ppfOf(version: 1 | 2 | 3, records: readonly PpfRecord[], options: { sourceSize?: number; undo?: boolean; diz?: string } = {}): Uint8Array {
  const out: number[] = [...new TextEncoder().encode(`PPF${version}0`), version - 1];
  add(out, new TextEncoder().encode("a test patch".padEnd(50, " ")));
  const u32 = (value: number): number[] => [value & 0xff, (value >>> 8) & 0xff, (value >>> 16) & 0xff, (value >>> 24) & 0xff];
  if (version === 2) add(out, u32(options.sourceSize ?? 0), new Array<number>(1024).fill(0));
  if (version === 3) add(out, [0, 0, options.undo === true ? 1 : 0, 0]);
  for (const record of records) {
    add(out, u32(record.offset));
    if (version === 3) add(out, [0, 0, 0, 0]);
    add(out, [record.bytes.length], record.bytes);
    if (version === 3 && options.undo === true) add(out, new Array<number>(record.bytes.length).fill(0xee));
  }
  if (options.diz !== undefined) {
    const diz = new TextEncoder().encode(options.diz);
    add(out, new TextEncoder().encode("@BEGIN_FILE_ID.DIZ"), diz, new TextEncoder().encode("@END_FILE_ID.DIZ"));
    if (version === 2) add(out, u32(diz.length));
    else add(out, [diz.length & 0xff, (diz.length >>> 8) & 0xff]);
  }
  return Uint8Array.from(out);
}
