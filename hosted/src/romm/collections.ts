// RomM's collection routes: a viewer's collections and favourites, and the smart lists.
//
// Argosy is the caller (`RomMApi`, `RomMCollectionSyncService`):
//
//   * `GET api/collections?is_favorite=` — a bare list of `RomMCollection`. **Moshi codegen throws
//     on a missing non-null key, or on `null` for a non-null field with a default**, and one bad
//     entry fails the whole list, so every entry carries every field (`collectionPayload`).
//   * `POST api/collections?is_favorite=` — multipart with `name` and `description` parts.
//   * `PUT api/collections/{id}` — multipart with one `rom_ids` part, a JSON array, replacing the
//     roms; name and description are kept when absent, as RomM keeps them.
//   * `DELETE api/collections/{id}`.
//   * `GET api/collections/smart` — a bare list it reads as `RomMAutoCollection` (name, description,
//     rom_ids); RomM's `SmartCollectionSchema` is served whole.
//
// `is_favorite` on the list is honoured as a filter. RomM 5 ignores it and answers everything, which
// made Argosy import its favourites as an ordinary collection named "Favorites" as well; filtering is
// what the client asked for, and neither of its two calls is worse for it.
//
// `GET api/collections/virtual` is **not** here: it is built separately (franchise series).
//
// The bodies are multipart (`bodyBase64`, ether#645, as for save uploads); a JSON body with the
// same fields is read too.

import { error, instantParam, json, type Response } from "../http.ts";
import type { Context } from "./routes.ts";
import { formField, multipartOf } from "./saves.ts";
import {
  COLLECTION_OWNER,
  CollectionError,
  CollectionStore,
  collectionPayload,
  parseRomIds,
  type CollectionRecord,
} from "../intake/user-collections.ts";
import { TOP_OVERALL, readSmartLists } from "../intake/smart-collections.ts";
import { readAiCollections, themesFor } from "../intake/ai-collections.ts";
import { aiCollectionSettings, readSettings } from "../settings.ts";
import { crc32 } from "../sources/crc32.ts";
import { utf8Encode } from "../sources/bytes.ts";

/** The smart list of every platform together; no platform id is this small (`platformId` is a CRC-32). */
export const OVERALL_SMART_ID = 1;

/** `GET /api/collections` — the viewer's collections, favourites included unless filtered. */
export async function collections(ctx: Context): Promise<Response> {
  let records = await new CollectionStore(ctx.host.kv, ctx.viewer).list();
  const favourite = boolOf(ctx.query.get("is_favorite"));
  if (favourite !== null) records = records.filter((record) => record.isFavorite === favourite);
  records = updatedAfter(records, ctx.query.get("updated_after"));
  return json(200, records.map(collectionPayload));
}

/** `GET /api/collections/identifiers` — every collection's id. */
export async function collectionIdentifiers(ctx: Context): Promise<Response> {
  return json(200, (await new CollectionStore(ctx.host.kv, ctx.viewer).list()).map((record) => record.id));
}

/** `GET /api/collections/{id}`. */
export async function collection(ctx: Context, id: number): Promise<Response> {
  const record = await new CollectionStore(ctx.host.kv, ctx.viewer).get(id);
  if (record === null) return error(404, `Collection with ID ${id} not found`);
  return json(200, collectionPayload(record));
}

/** `POST /api/collections` — create one; `is_favorite` and `is_public` are query parameters, as in RomM. */
export async function createCollection(ctx: Context): Promise<Response> {
  const fields = formOf(ctx);
  if ("detail" in fields) return error(400, fields.detail);
  const isFavorite = boolOf(ctx.query.get("is_favorite")) ?? boolOf(fields.is_favorite ?? null) ?? false;
  const isPublic = boolOf(ctx.query.get("is_public")) ?? boolOf(fields.is_public ?? null) ?? false;
  try {
    const { record } = await new CollectionStore(ctx.host.kv, ctx.viewer).create({
      name: fields.name ?? "",
      ...(fields.description === undefined ? {} : { description: fields.description }),
      isFavorite,
      isPublic,
    });
    const romIds = fields.rom_ids;
    if (romIds === undefined || romIds.trim() === "") return json(200, collectionPayload(record));
    // RomM's create takes no roms, but a JSON client that sends them should not have to call twice.
    const parsed = parseRomIds(romIds);
    if ("detail" in parsed) return error(422, parsed.detail);
    const updated = await new CollectionStore(ctx.host.kv, ctx.viewer).update(record.id, { romIds: parsed });
    return json(200, collectionPayload(updated ?? record));
  } catch (caught) {
    if (caught instanceof CollectionError) return error(caught.status, caught.message);
    throw caught;
  }
}

/** `PUT /api/collections/{id}` — replace the roms, and the name or description when sent. */
export async function updateCollection(ctx: Context, id: number): Promise<Response> {
  const store = new CollectionStore(ctx.host.kv, ctx.viewer);
  if ((await store.get(id)) === null) return error(404, `Collection with ID ${id} not found`);
  const fields = formOf(ctx);
  if ("detail" in fields) return error(400, fields.detail);
  // RomM declares `rom_ids` required (`Form(...)`): FastAPI answers its absence with a 422.
  if (fields.rom_ids === undefined) return error(422, "rom_ids is required");
  const romIds = parseRomIds(fields.rom_ids);
  if ("detail" in romIds) return error(422, romIds.detail);
  const isPublic = boolOf(ctx.query.get("is_public"));
  try {
    const updated = await store.update(id, {
      romIds,
      ...(fields.name === undefined ? {} : { name: fields.name }),
      ...(fields.description === undefined ? {} : { description: fields.description }),
      ...(isPublic === null ? {} : { isPublic }),
    });
    if (updated === null) return error(404, `Collection with ID ${id} not found`);
    return json(200, collectionPayload(updated));
  } catch (caught) {
    if (caught instanceof CollectionError) return error(caught.status, caught.message);
    throw caught;
  }
}

/** `DELETE /api/collections/{id}` — RomM answers `null`. */
export async function deleteCollection(ctx: Context, id: number): Promise<Response> {
  if (!(await new CollectionStore(ctx.host.kv, ctx.viewer).remove(id))) return error(404, `Collection with ID ${id} not found`);
  return json(200, null);
}

/**
 * `GET /api/collections/smart` — the lists maintenance built (`intake/smart-collections.ts`).
 *
 * One KV read for the lists and the viewer's platform list for their names: a platform the owner's
 * Rules hide, or one no longer served, contributes nothing. Nothing is computed here. Before the
 * first lists are built this is `[]`, which Argosy reads as "no smart collections yet".
 */
export async function smartCollections(ctx: Context): Promise<Response> {
  // The lists are the library's, the same for everyone; each is reported as the asking viewer's.
  const userId = ctx.signedIn?.userId ?? 0;
  const lists = await readSmartLists(ctx.host);
  const platforms = [...(await ctx.catalogue.platforms())].sort((a, b) => a.name.localeCompare(b.name));
  const out: SmartPayload[] = [];
  const everywhere: Array<[number, number]> = [];
  let latest = "";
  for (const platform of platforms) {
    const list = lists.platforms[platform.slug];
    if (list === undefined || list.top.length === 0) continue;
    for (const entry of list.top) everywhere.push(entry);
    if (list.at > latest) latest = list.at;
  }
  if (everywhere.length > 0) {
    // Stable: equal ratings keep platform order, so the list does not reshuffle between calls.
    const best = everywhere.map((entry, at) => ({ entry, at })).sort((a, b) => b.entry[1] - a.entry[1] || a.at - b.at);
    const ids = [...new Set(best.map(({ entry }) => entry[0]))].slice(0, TOP_OVERALL);
    out.push(
      smartPayload(userId, OVERALL_SMART_ID, "Top rated", `The ${ids.length} games in the library with the highest LaunchBox community rating.`, ids, latest),
    );
  }
  // **The model's themed lists first** (`intake/ai-collections.ts`): a shelf someone browses to, where
  // the top-rated lists are a ranking. An empty list (too few matches) is left out.
  // Only the themes configured now: a request the owner removed stops showing at once, before
  // maintenance next rewrites the lists.
  const current = new Map(themesFor(platforms, aiCollectionSettings(await readSettings(ctx.host))).map((theme) => [theme.key, theme.name]));
  const themed = Object.entries(await readAiCollections(ctx.host))
    .filter(([key, list]) => list.ids.length > 0 && current.has(key))
    .map(([key, list]) => smartPayload(userId, aiCollectionId(key), current.get(key) ?? list.name, "Picked by your language model from the games in your library.", list.ids, list.at));
  for (let i = themed.length - 1; i >= 0; i -= 1) out.unshift(themed[i]!);
  const since = instantParam(ctx.query.get("updated_after") ?? "");
  return json(200, since !== null ? out.filter((entry) => Date.parse(entry.updated_at) > since) : out);
}

/** RomM's `SmartCollectionSchema`, whole. */
export interface SmartPayload {
  id: number;
  name: string;
  description: string;
  rom_ids: number[];
  rom_count: number;
  path_cover_small: null;
  path_cover_large: null;
  path_covers_small: string[];
  path_covers_large: string[];
  filter_criteria: Record<string, never>;
  filter_summary: string;
  is_public: boolean;
  is_favorite: boolean;
  is_virtual: boolean;
  is_smart: boolean;
  user_id: number;
  owner_username: string;
  created_at: string;
  updated_at: string;
}

function smartPayload(userId: number, id: number, name: string, description: string, romIds: number[], at: string): SmartPayload {
  return {
    id,
    name,
    description,
    rom_ids: romIds,
    rom_count: romIds.length,
    path_cover_small: null,
    path_cover_large: null,
    path_covers_small: [],
    path_covers_large: [],
    filter_criteria: {},
    filter_summary: "Highest LaunchBox community rating",
    is_public: false,
    is_favorite: false,
    is_virtual: false,
    is_smart: true,
    user_id: userId,
    owner_username: COLLECTION_OWNER,
    created_at: at,
    updated_at: at,
  };
}

/** RomM's `updated_after`: only what changed since, when the value is a date. */
function updatedAfter(records: CollectionRecord[], raw: string | null): CollectionRecord[] {
  const since = instantParam(raw ?? "");
  return since !== null ? records.filter((record) => Date.parse(record.updatedAt) > since) : records;
}

function boolOf(raw: string | null): boolean | null {
  if (raw === null) return null;
  const value = raw.trim().toLowerCase();
  if (/^(1|true|t|yes|y|on)$/.test(value)) return true;
  if (/^(0|false|f|no|n|off)$/.test(value)) return false;
  return null;
}

const FIELDS = ["name", "description", "rom_ids", "is_favorite", "is_public"] as const;

/**
 * The form fields a collection request carries: multipart (what Argosy sends), or a JSON object
 * with the same names (`rom_ids` as an array or as its JSON text). A field left out is absent, so
 * an update can tell "keep the name" from "set it empty". An empty body is no fields.
 */
function formOf(ctx: Context): Partial<Record<(typeof FIELDS)[number], string>> | { detail: string } {
  const multipart = multipartOf(ctx);
  if (multipart !== null && "detail" in multipart) return multipart;
  const out: Partial<Record<(typeof FIELDS)[number], string>> = {};
  if (multipart !== null) {
    for (const name of FIELDS) {
      if (multipart.some((part) => part.name === name && part.fileName === "")) out[name] = formField(multipart, name);
    }
    return out;
  }
  const text = ctx.body.trim();
  if (text === "") return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { detail: "the request body must be multipart/form-data or a JSON object" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { detail: "the request body must be multipart/form-data or a JSON object" };
  }
  const body = parsed as Record<string, unknown>;
  for (const name of FIELDS) {
    const value = body[name];
    if (value === undefined || value === null) continue;
    out[name] = typeof value === "string" ? value : JSON.stringify(value);
  }
  return out;
}


/**
 * A themed list's id: stable for its key, from 1,000 up. A top-rated list's is 1 or its platform's
 * CRC-32-based `platformId`; meeting one of those is a chance of about one in a billion per list.
 */
export function aiCollectionId(key: string): number {
  return 1_000 + (Number.parseInt(crc32(utf8Encode(`ai:${key}`)), 16) % 1_000_000_000);
}
