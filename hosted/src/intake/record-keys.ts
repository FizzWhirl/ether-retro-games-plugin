// One KV key per record, found by listing its prefix (ADR-0118).
//
// Several instances of the plugin answer at once and Ether's KV has no compare-and-swap, so a list of
// records kept in one value loses an entry whenever two requests write it together, with both answered
// 200. So no record is listed anywhere but by its own key: a write touches that key alone, and
// `kv.list(prefix)` is the list. It answers every key the plugin may hold, sorted, in one call
// (`docs/upstream/contract.md`, "KV").
//
// **An id is random, and no record has it when it is given out.** Of two billion, a deleted record's id, or
// another request's, is as good as never drawn again, though nothing remembers it. "The highest plus one"
// gave two uploads at once the same id, and gave a deleted record's id to the next one, so a client that
// remembered it wrote one game's save over another's.

import { utf8Encode } from "../sources/bytes.ts";
import { sha1Hex } from "../sources/sha1.ts";

/** The largest id: Grout's `int` has 32 bits on a 32-bit ARM handheld. */
const MAX_ID = 0x7fffffff;

/** The longest key Ether's KV stores, in bytes (`kvPut`, `docs/upstream/contract.md`, "KV"). */
export const MAX_KEY_BYTES = 256;

/** Calls to {@link randomHex} in this runtime, so two in one clock tick still differ. */
let calls = 0;

/**
 * 160 bits no other call answers, as hex. The guest has no crypto module (`docs/upstream/contract.md`,
 * "Randomness in the guest"), so they are SHA-1 over everything that differs between two calls: the
 * clocks, `Math.random` and a counter. Not for a secret.
 */
export function randomHex(salt: string): string {
  calls += 1;
  return sha1Hex(utf8Encode(`${salt}:${calls}:${Date.now()}:${globalThis.performance?.now?.() ?? 0}:${Math.random()}:${Math.random()}`));
}

/** An id no key among `keys` ends in. Give it every viewer's keys: an id names one record whoever asks. */
export function unusedId(keys: readonly string[]): number {
  const held = new Set(keys.map(idIn));
  for (;;) {
    const id = Number.parseInt(randomHex("id").slice(0, 8), 16) & MAX_ID;
    if (id > 0 && !held.has(id)) return id;
  }
}

/** The record id a key ends in, or NaN. */
export function idIn(key: string): number {
  const last = key.slice(key.lastIndexOf(":") + 1);
  return /^\d+$/.test(last) ? Number(last) : Number.NaN;
}

/** Whether Ether refused a write because the plugin's storage is full (the host fault `quota_exceeded`). */
export function isQuotaError(caught: unknown): boolean {
  return /quota/i.test(String((caught as { message?: unknown })?.message ?? caught));
}
