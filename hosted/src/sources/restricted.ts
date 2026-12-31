// Which archive.org items are limited to signed-in users, remembered from the metadata the plugin
// already reads.
//
// **How an item says so.** `/metadata/<identifier>` carries `metadata.access-restricted-item: "true"`
// and lists the `loggedin` collection for an item the Internet Archive serves only to signed-in
// accounts. Measured 2026-11-21: 118 of the 234 sets the plugin reads are, mostly disc platforms
// (PS3 34, Xbox 33, arcade 10, PSX 10, Wii U 9, Dreamcast 6, PSP 5, …); `rr-example-playstation-j` is
// one. An anonymous request for one of their files answers 401.
//
// **Why it is worth knowing before a request.** The plugin's own fetches carry the account
// (`archive-account.ts`), so for them the flag changes nothing. Two things do not:
//
//   * `http.hash`, the host-side remote hash, carries headers only when the plugin passes them
//     (ether#660), so the resolver hashes a restricted item signed (`withArchiveAccount`), and
//     Ether keeps the headers on archive.org's redirect to the storage node (#688).
//   * with no account at all, nothing can reach the file, and the honest answer says so rather than
//     reporting a 401 or a vague "nothing found".
//
// **Where it is stored.** One KV key holding the identifiers that are restricted, written when a
// fresh `/metadata` read disagrees with it. Every set the index build reads goes through that read
// (`ArchiveOrgProvider.files`), so the flag is built with the set index; search tiers add the items
// they look at. A listing served from the files cache (24 h, `files-cache.ts`) is not re-read, so an
// install that read its sets before this existed learns their flags as the cache turns over. A lost
// write (two instances updating at once) costs one flag until the next read: it is a hint that picks
// a cheaper path and a clearer reason, never what decides whether bytes are served.

import type { Host, KvService } from "../host.ts";
import { httpParts } from "../qs.ts";
import { RememberedParse } from "../remembered.ts";
import { accountConfigured, refusalInError } from "./archive-account.ts";
// @full-only
import { ENROMS_ITEM } from "./enroms.ts";
// @end-full

/** The KV key: a JSON array of restricted identifiers. */
export const RESTRICTED_KEY = "archive:restricted:v1";

/**
 * The most identifiers kept. The sets are 234 today and a search adds a few items per resolve, so
 * this bounds the key (~200 KB at worst) without ever being reached in practice. The oldest go first.
 */
export const RESTRICTED_LIMIT = 4000;

/** Whether a `/metadata` answer describes an item only signed-in users may download. */
export function isRestrictedMetadata(body: unknown): boolean {
  const metadata = (body as { metadata?: Record<string, unknown> } | null)?.metadata;
  if (typeof metadata !== "object" || metadata === null) return false;
  const flag = metadata["access-restricted-item"];
  if (flag === true || (typeof flag === "string" && flag.trim().toLowerCase() === "true")) return true;
  const collection = metadata.collection;
  const collections = Array.isArray(collection) ? collection : [collection];
  return collections.some((name) => typeof name === "string" && name.trim().toLowerCase() === "loggedin");
}

async function readIds(kv: KvService): Promise<string[]> {
  try {
    return idsIn((await Promise.resolve(kv.get(RESTRICTED_KEY))) ?? "");
  } catch {
    return [];
  }
}

/** The identifiers of a stored list; none for no list or one that does not parse. */
function idsIn(raw: string): string[] {
  if (raw === "") return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string" && id !== "") : [];
  } catch {
    return [];
  }
}

/**
 * Items known restricted without a metadata read: En-ROMs (ADR-0091), whose files the En-ROMs source
 * names from its DAT, so no `/metadata` read ever teaches the flag.
 */
// @full-only
const ALWAYS_RESTRICTED: readonly string[] = [ENROMS_ITEM];
// @end-full
// @marketplace const ALWAYS_RESTRICTED: readonly string[] = [];

/** The set made from the stored list, by the list's text: a listing asks about every game it holds. */
const restrictedSets = new RememberedParse((raw: string): ReadonlySet<string> => new Set([...ALWAYS_RESTRICTED, ...idsIn(raw)]));

/** The restricted identifiers this install has seen, and those always known. Never throws. */
export async function restrictedItems(kv: KvService | undefined): Promise<ReadonlySet<string>> {
  let raw: string | null = null;
  try {
    raw = kv === undefined ? null : await Promise.resolve(kv.get(RESTRICTED_KEY));
  } catch {
    raw = null;
  }
  return restrictedSets.of("", raw ?? "");
}

/**
 * Record what a fresh `/metadata` read said about one item. Writes only on a change, and never
 * throws: losing this write costs a cheaper path once, nothing more.
 */
export async function noteRestriction(kv: KvService | undefined, identifier: string, restricted: boolean): Promise<void> {
  if (kv === undefined || identifier === "") return;
  try {
    const ids = await readIds(kv);
    const has = ids.includes(identifier);
    if (has === restricted) return;
    const next = restricted ? [...ids, identifier] : ids.filter((id) => id !== identifier);
    await Promise.resolve(kv.put(RESTRICTED_KEY, JSON.stringify(next.slice(-RESTRICTED_LIMIT))));
  } catch {
    // A flag not written is learnt again at the next read.
  }
}

/**
 * Whether a copy the plugin would list and have a job fetch is out of reach: its item is limited to
 * signed-in users and no account is saved. A local read (the flag's KV key, the settings and the
 * secret), so a listing, a ticket and a job decide alike; a saved account that fails to sign in is
 * the job's to find out.
 */
export async function beyondAccount(host: Host, identifier: string): Promise<boolean> {
  if (!(await restrictedItems(host.kv)).has(identifier)) return false;
  return !(await reachesMembers(host));
}

/** Whether whoever downloads the copies has an account: this plugin, or the one it finds them for ({@link downloadedElsewhere}). */
export async function reachesMembers(host: Host): Promise<boolean> {
  return (await accountConfigured(host).catch(() => false)) || (await elsewhere(host));
}

let elsewhere: (host: Host) => Promise<boolean> = async () => false;

/** The source plugin finds copies that another plugin downloads, with an account of its own (`editions/sources.ts`). */
export function downloadedElsewhere(signedIn: (host: Host) => Promise<boolean>): void {
  elsewhere = signedIn;
}

/**
 * Learn from a fetch archive.org refused (401 or 403) that its item is limited to signed-in users, so
 * a copy decided from {@link beyondAccount} is passed by from the next call. Never throws.
 *
 * A refusal while a saved account could not sign in arrives as `ArchiveSignInError`
 * (`withArchiveAccount`), whose message is not a refusal, so a sign-in that timed out never marks
 * the item.
 */
export async function noteRefusal(kv: KvService | undefined, url: string, caught: unknown): Promise<void> {
  const identifier = identifierOf(url);
  if (identifier !== null && refusalInError(caught) !== null) await noteRestriction(kv, identifier, true);
}

/**
 * The item identifier in an archive.org download URL (`https://archive.org/download/<id>/<file>`),
 * or null for any other URL.
 */
export function identifierOf(url: string): string | null {
  const parts = httpParts(url);
  if (parts === null) return null;
  const host = parts.hostname.toLowerCase();
  if (host !== "archive.org" && !host.endsWith(".archive.org")) return null;
  const found = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/?#]*\/download\/([^/?#]+)/.exec(url.trim());
  if (found === null) return null;
  try {
    return decodeURIComponent(found[1]!);
  } catch {
    return found[1]!;
  }
}

/** Why a restricted item cannot be reached, in words an owner can act on. */
export function needsAccountReason(label: string, signInNote: string | null): string {
  return signInNote === null
    ? `${label}: the Internet Archive limits this item to signed-in users, and no Internet Archive account ` +
        "is saved in the plugin's settings, so it can't be downloaded or streamed"
    : `${label}: the Internet Archive limits this item to signed-in users, and the saved account could not ` +
        `sign in (${signInNote.replace(/\.$/, "")}), so it can't be downloaded or streamed`;
}
