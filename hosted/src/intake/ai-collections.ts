// Collections picked by the owner's language model: themed lists of games the library holds.
//
// Argosy shows RomM's smart collections (`GET /api/collections/smart`) as ready-made shelves. These
// add themed ones ("Couch co-op classics", "Essential Super Nintendo") to the top-rated lists
// (`intake/smart-collections.ts`). Each is one model call, made by maintenance at most one theme a
// slice and within the owner's daily limit (`intake/ai.ts`): one slice after another while a list is
// still to fill, so a new install has its shelves minutes after its games,
// through the same path as a search that reads like a question (`romm/ai-search.ts`): the model names
// games, and each is looked up in the catalogue with the owner's 1G1R choice, so a game the model
// invents or the library lacks is simply absent. **Tailored to the owner's 1G1R choice**: the model is
// told their regions and languages and asked for games released there, and a game whose chosen release
// suits neither is left off the shelf (`suitsSelection`). A list is asked again after
// `AI_COLLECTION_REFRESH_MS` or when the 1G1R choice changes, which changes both.

import type { Catalogue } from "../catalogue.ts";
import type { Host } from "../host.ts";
import { askForGames } from "../romm/ai-search.ts";
import { selectionFingerprint, selectionFrom } from "./one-game-one-rom.ts";
import { MAIN_ESSENTIAL_PLATFORMS, aiCollectionSettings, oneGameOneRomSettings, readSettings, type AiEssentialsMode } from "../settings.ts";
import { crc32 } from "../sources/crc32.ts";
import { utf8Encode } from "../sources/bytes.ts";
import { AI_WAIT_KEY, aiAbsent, aiAnswered, aiBackOff, noModel } from "./ai.ts";

/** How long one list's model call may take at most: a job may give the model more than a search does. */
export const AI_COLLECTION_MS = 18_000;
/**
 * The least slice a list's call starts with. A maintenance slice is 20 s and its own checks come
 * first, so a gate of the full 18 s and a second never opened (measured live, 2026-11-30); the call
 * is given what the slice has left instead, up to `AI_COLLECTION_MS`.
 */
export const AI_COLLECTION_MIN_MS = 15_000;
/** Games asked for per list; enough to survive strict retail-title matching. */
export const AI_COLLECTION_GAMES = 20;
/** A list is asked again after this long. */
export const AI_COLLECTION_REFRESH_MS = 30 * 24 * 60 * 60 * 1000;
/** A list with fewer matches than this is kept empty rather than shown as a shelf of two. */
const MIN_GAMES = 4;

export const AI_COLLECTIONS_KEY = "aicol:v2:lists";

/** How a named game is matched to the library (`romm/ai-search.ts`): raised when it changes, so every list is asked again. */
const MATCHING = 2;

/** A theme: what the shelf is called, and what the model is asked. */
export interface Theme {
  key: string;
  name: string;
  ask: string;
  /** Platforms the answer is limited to; absent for the whole library. */
  scope?: string[];
}

/**
 * The themes for this library: the owner's collections in their order (`aiCollections`, the ready-made
 * ones until changed), then an "Essential …" list for the selected platforms (`none`, `main`, or `custom`).
 */
export function themesFor(
  platforms: ReadonlyArray<{ slug: string; name: string; records: number }>,
  own: {
    collections: ReadonlyArray<{ name: string; ask: string }>;
    essentials: AiEssentialsMode;
    essentialPlatforms?: ReadonlyArray<string>;
  } = aiCollectionSettings({}),
): Theme[] {
  const owned: Theme[] = own.collections.map((row) => ({
    key: `theme:${crc32(utf8Encode(row.ask.toLowerCase()))}`,
    name: row.name,
    ask: row.ask,
  }));
  if (own.essentials === "none") return owned;
  const targets = own.essentials === "main" ? MAIN_ESSENTIAL_PLATFORMS : (own.essentialPlatforms ?? []);
  const bySlug = new Map(platforms.filter((platform) => platform.records > 0).map((platform) => [platform.slug, platform]));
  const essentials: Theme[] = [];
  const seen = new Set<string>();
  for (const rawSlug of targets) {
    const slug = rawSlug.toLowerCase();
    if (seen.has(slug)) continue;
    seen.add(slug);
    const platform = bySlug.get(slug);
    if (platform === undefined) continue;
    essentials.push({
      key: `essential:${platform.slug}`,
      name: `Essential ${platform.name}`,
      ask: `the essential, most acclaimed ${platform.name} games`,
      scope: [platform.slug],
    });
  }
  return [...owned, ...essentials];
}

export interface AiList {
  name: string;
  ids: number[];
  /** When it was asked (ISO). */
  at: string;
  /** The 1G1R choice it was matched under (`selectionFingerprint`), and how (`MATCHING`). */
  selection: string;
}

export async function readAiCollections(host: Pick<Host, "kv">): Promise<Record<string, AiList>> {
  try {
    const raw = await host.kv.get(AI_COLLECTIONS_KEY);
    const parsed = raw === null ? null : (JSON.parse(raw) as { lists?: Record<string, AiList> });
    return parsed?.lists ?? {};
  } catch {
    return {};
  }
}

/** The themes asked for without an answer since the last one: each due theme has its turn before one is asked again. */
export const AI_UNANSWERED_KEY = "aicol:v1:unanswered";

async function readUnanswered(host: Pick<Host, "kv">): Promise<string[]> {
  try {
    const parsed: unknown = JSON.parse((await host.kv.get(AI_UNANSWERED_KEY)) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((key): key is string => typeof key === "string") : [];
  } catch {
    return [];
  }
}

/** The themes, their lists, and those still to fill: no list, or one made for another 1G1R choice or way of matching. */
async function listsState(host: Host, catalogue: Catalogue) {
  const settings = await readSettings(host);
  const selection = `${selectionFingerprint(selectionFrom({ oneGameOneRom: oneGameOneRomSettings(settings) }))}:match${MATCHING}`;
  const lists = await readAiCollections(host);
  const themes = themesFor(await catalogue.platforms(), aiCollectionSettings(settings));
  // The emptiest shelf first: one with no games yet is worth more than a fresh answer for a full one.
  const held = (theme: Theme): number => lists[theme.key]?.ids.length ?? 0;
  const toFill = themes.filter((theme) => lists[theme.key]?.selection !== selection).sort((a, b) => held(a) - held(b));
  return { selection, lists, themes, toFill };
}

/** Whether a list is still to fill, for a slice with no time left to ask for it. */
export async function listsToFill(host: Host, catalogue: Catalogue): Promise<boolean> {
  return (await listsState(host, catalogue)).toFill.length > 0;
}

/**
 * Ask the model for the next theme to fill (it has no list, or one made for another 1G1R choice or way
 * of matching), or with `refresh` one whose list is old. Returns what was asked, with `more` when it
 * answered and others are still to fill; null when nothing is due, Ether has no language model (or the model is waited on after an
 * unusable answer, `AI_WAIT_KEY`).
 */
export async function nextAiCollection(
  host: Host,
  catalogue: Catalogue,
  now: () => number = Date.now,
  timeoutMs: number = AI_COLLECTION_MS,
  refresh = true,
): Promise<{ called: string; note: string; more: boolean } | null> {
  if (host.ai === undefined) return null;
  const waitUntil = Number((await host.kv.get(AI_WAIT_KEY)) ?? NaN);
  if (Number.isFinite(waitUntil) && now() < waitUntil) return null;
  const { selection, lists, themes, toFill } = await listsState(host, catalogue);
  const old = (theme: Theme): boolean => now() - Date.parse(lists[theme.key]?.at ?? "") >= AI_COLLECTION_REFRESH_MS;
  const waiting = toFill.length > 0 || !refresh ? toFill : themes.filter(old);
  let unanswered = await readUnanswered(host);
  if (waiting.every((theme) => unanswered.includes(theme.key))) unanswered = [];
  const due = waiting.find((theme) => !unanswered.includes(theme.key));
  if (due === undefined) return null;
  let games: Awaited<ReturnType<typeof askForGames>>;
  try {
    games = await askForGames(host, catalogue, due.ask, due.scope, { timeoutMs: Math.min(AI_COLLECTION_MS, timeoutMs), games: AI_COLLECTION_GAMES, search: false, tailored: true });
  } catch (caught) {
    if (!noModel(caught)) throw caught;
    await aiAbsent(host, now());
    return null;
  }
  if (games === null) {
    // No answer (a timeout, an outage, a spent balance): wait, longer each time it happens again.
    const wait = await aiBackOff(host, now());
    await host.kv.put(AI_UNANSWERED_KEY, JSON.stringify([...unanswered, due.key]));
    return { called: `collection ${due.key}`, note: `the language model did not answer for "${due.name}"; asked again in ${Math.round(wait / 60_000)} minutes`, more: false };
  }
  await aiAnswered(host);
  const ids = games.length >= MIN_GAMES ? games.map((game) => game.id) : [];
  // Themes no longer offered (a platform that shrank) are dropped as the record is rewritten.
  const keep = new Set(themes.map((theme) => theme.key));
  const next: Record<string, AiList> = {};
  for (const [key, list] of Object.entries(lists)) if (keep.has(key)) next[key] = list;
  next[due.key] = { name: due.name, ids, at: new Date(now()).toISOString(), selection };
  await host.kv.put(AI_COLLECTIONS_KEY, JSON.stringify({ lists: next }));
  if (unanswered.includes(due.key)) await host.kv.put(AI_UNANSWERED_KEY, JSON.stringify(unanswered.filter((key) => key !== due.key)));
  return { called: `collection ${due.key}`, note: `"${due.name}": ${ids.length} games`, more: toFill.length > 1 };
}
