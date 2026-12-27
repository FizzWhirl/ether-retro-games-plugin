// A search that reads like a question, answered with the owner's language model (ether#702).
//
// RomM clients send one text box (`search_term`). A title ("Mega Man") is best answered by the index,
// which this module never replaces; a request ("most popular games of the 80s", "games like Zelda") has
// no title in it to match. For those the model lists games that answer it, and each is looked up in the
// catalogue the ordinary way (`Catalogue.page` with that title, which applies the owner's Rules, the
// published set and the aliases), so a game the model invents matches nothing, and only games the
// library holds come back. The ordinary search's own results follow, so a title that merely looked like
// a question ("Top Gear") still finds itself.
//
// Ether allows this only on a declared search route with `permissions.ai: "complete+search"` (v0.3.18):
// at most 20 s an answer, cached by Ether for 10 minutes per query, 10 uncached a minute per viewer.
// Anything that goes wrong (no service, no model, a timeout, a reply that does not parse) is the
// ordinary search, unchanged.

import type { Catalogue, Game, Page } from "../catalogue.ts";
import type { AiAnswer, Host } from "../host.ts";
import { noModel } from "../intake/ai.ts";
import { better, rankOf, readableRegions, selectionFingerprint, selectionFrom, suitsSelection, type OneGameOneRom } from "../intake/one-game-one-rom.ts";
import { oneGameOneRomSettings, readSettings } from "../settings.ts";
import { searchWords, withoutExtension } from "../sources/titles.ts";

/**
 * How long the model may take: Ether's most for a search (`MaxAISearchTimeout`, 20 s, v0.3.18). The
 * lookups come after it. Live, DeepSeek's `deepseek-flash` did not list 30 games in 15 s.
 */
export const AI_SEARCH_MS = 20_000;

/** How long looking the model's games up may take, after it answered. */
export const AI_LOOKUP_MS = 5_000;

/** The same for a list, which is kept for a month: long enough that a slow Mac does not cut it short. */
const AI_LIST_LOOKUP_MS = 20_000;

/** The most games the model is asked for. */
export const AI_SEARCH_GAMES = 20;

const WORDS = /\b(best|top|greatest|popular|famous|classic|favou?rite|underrated|hidden gems?|like|similar|games? (?:from|of|with|about|where|for|set|based|by)|(?:19)?[5-9]0'?s|20[0-2]0'?s|(?:19|20)\d\d|rpgs?|jrpgs?|platformers?|shoot ?'?em ?ups?|shmups?|beat ?'?em ?ups?|puzzle|racing|fighting|horror|sports|multiplayer|co-?op|two[- ]player|for kids)\b/i;

/**
 * Whether a search reads like a request rather than a title: five or more words, or a word that names
 * a kind of game, a decade or a judgement ("best", "like"). A plain title stays a plain search.
 */
export function looksLikeQuestion(query: string): boolean {
  const words = query.trim().split(/\s+/).filter((word) => word !== "");
  if (words.length >= 5) return true;
  return words.length >= 2 && WORDS.test(query);
}

/** Non-retail extras and fan edits that must never fill a curated collection shelf. */
const UNSUITABLE_COLLECTION_TITLE =
  /\b(proto(type)?|beta|demo|sample|kiosk|hack|pirate|unl|aftermarket|bonus disc|soundtrack|the album|survival guide|strategy guide|prologue|preview|trial|rhdn \d+|recarbonated|making of|companion)\b/i;

function systemFor(games: number, tailored: boolean, collection: boolean): string {
  return (
    "You help search a library of retro video games. Given a request, list the games that best answer it, " +
    "most relevant first. " +
    (collection
      ? "List only widely acclaimed, full retail games that strictly fit the request (no demos, bonus discs, soundtracks, strategy guides, prologues, ROM hacks, fan translations, or tangential fits). " +
        "When no single platform is requested, spread picks across multiple platforms and avoid repeating the same franchise more than twice unless the request is about one series. "
      : "") +
    "Use each game's exact official English retail release title. Give its platform as one of the " +
    "platform slugs provided when you know which; otherwise an empty string. If the request names one " +
    (tailored
      ? "game, return that game. The player plays games in the languages given, and failing that from the regions given, " +
        "each in that order of preference: choose games released in those languages or there, and leave out games that never were. "
      : "game, return that game. ") +
    `At most ${games} games. Answer straight away, without deliberating. Reply only with JSON: ` +
    '{"games": [{"title": "…", "platform": "<slug or empty>"}]}.'
  );
}

/** The games an answer names, or null when it is not the list that was asked for. */
function parse(answer: AiAnswer): Array<{ title: string; platform: string }> | null {
  let value: unknown = answer.json;
  if (value === undefined || value === null) {
    const text = (answer.text ?? "").trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
    const start = text.search(/[{[]/);
    const end = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
    try {
      value = JSON.parse(start >= 0 && end > start ? text.slice(start, end + 1) : text);
    } catch {
      return null;
    }
  }
  const rows = Array.isArray((value as { games?: unknown })?.games) ? (value as { games: unknown[] }).games : Array.isArray(value) ? value : null;
  if (rows === null) return null;
  const out: Array<{ title: string; platform: string }> = [];
  for (const row of rows) {
    const named = typeof row === "string" ? row : (row as { title?: unknown })?.title;
    const title = typeof named === "string" ? named.trim() : "";
    const platform = typeof (row as { platform?: unknown })?.platform === "string" ? (row as { platform: string }).platform.trim().toLowerCase() : "";
    if (title.length >= 2 && title.length <= 120) out.push({ title, platform });
  }
  return rows.length > 0 && out.length === 0 ? null : out.slice(0, AI_SEARCH_GAMES);
}

/** A title's parts, as words: `Shin Megami Tensei - Persona 3 Portable (USA)` is two. */
function partsOf(title: string): string[] {
  return withoutExtension(title)
    .replace(/\s*(\([^()]*\)|\[[^\]]*\])/g, "")
    .split(/:\s|\s[-–—]\s/)
    .map((part) => searchWords(part).join(" "))
    .filter((part) => part !== "");
}

/**
 * How well a game's title answers the one named, 0 for not at all. The best is the same name, whatever
 * its punctuation, articles and tags. Then a series name one of the two leaves out: `Persona 3 Portable`
 * is `Shin Megami Tensei - Persona 3 Portable`. Then a subtitle the library leaves out: `Lumines: Puzzle
 * Fusion` is `Lumines`.
 */
function matchOf(named: string, held: string): number {
  const wanted = partsOf(named);
  const parts = partsOf(held);
  if (wanted.length === 0 || parts.length === 0) return 0;
  const name = wanted.join(" ");
  if (parts.join(" ") === name) return 4;
  // One word is a series as often as a game, so it is not looked for behind another name.
  if (name.includes(" ") && parts.slice(1).join(" ") === name) return 3;
  return wanted.length > 1 && parts.join(" ") === wanted[0] ? 2 : 0;
}

/**
 * The catalogue game that best answers one title: the closest name (`matchOf`) over one that only begins
 * with it, then, among those, **the owner's 1G1R preference when 1G1R is on** (their region and language
 * order, dump status, a release over a revision or a prototype: the rank publish chooses by, so a
 * question picks the release a browse would show). With 1G1R off: a release over a prototype, demo
 * or hack, then USA or World, then Europe.
 *
 * When `strict` is true (building curated collections), reject non-retail extras/hacks and require
 * a name that `matchOf` accepts rather than one that only begins the same.
 *
 * With 1G1R on the catalogue search already holds only each game's chosen release, so this decides
 * only between entries 1G1R kept apart (different games, or variants it could not group).
 */
function best(title: string, items: readonly Game[], selection: OneGameOneRom, strict: boolean): Game | null {
  const start = searchWords(title).join(" ");
  const scoreOf = (game: Game): number => {
    const score = matchOf(title, game.title);
    return score === 0 && !strict && searchWords(game.title).join(" ").startsWith(start) ? 1 : score;
  };
  const fallback = (game: Game): number => {
    const tags = `${game.region ?? ""} ${game.title}`;
    let points = /\b(usa|world)\b/i.test(tags) ? 2 : /\b(europe|uk|australia)\b/i.test(tags) ? 1 : 0;
    // A prototype, demo or hack is never the game a viewer asked for while a release is held.
    if (/\b(proto(type)?|beta|demo|sample|kiosk|hack|pirate|unl|aftermarket)\b/i.test(game.title)) points -= 3;
    return -points;
  };
  const rank = (game: Game): number[] => [
    -scoreOf(game),
    ...(selection.enabled ? rankOf({ id: game.id, title: game.title }, selection) : [fallback(game)]),
  ];
  let chosen: Game | null = null;
  let top: number[] | null = null;
  for (const game of items) {
    if (strict && UNSUITABLE_COLLECTION_TITLE.test(game.title)) continue;
    if (scoreOf(game) === 0) continue;
    const held = rank(game);
    if (top === null || better(held, top)) {
      top = held;
      chosen = game;
    }
  }
  return chosen;
}

/** The owner's 1G1R setting, read as publish reads it; off when the settings cannot be read. */
async function oneGameOneRomOf(host: Host): Promise<OneGameOneRom> {
  try {
    return selectionFrom({ oneGameOneRom: oneGameOneRomSettings(await readSettings(host)) });
  } catch {
    return selectionFrom(undefined);
  }
}

const memo = new Map<string, { at: number; games: Game[] }>();
const MEMO_MS = 10 * 60_000;

/**
 * The games a question asks for, in the model's order, or null when the model could not be used (the
 * caller then searches as before). `scope` is the client's platform filter, kept: the model is told only
 * those platforms, and games are looked up only there.
 */
export async function askForGames(
  host: Host,
  catalogue: Catalogue,
  query: string,
  scope: readonly string[] | undefined,
  /**
   * For a caller other than a search route (`intake/ai-collections.ts`): its own time and list length,
   * and no `searchQuery`, which Ether accepts only on a declared search route.
   */
  options: { timeoutMs?: number; games?: number; search?: boolean; tailored?: boolean; viewer?: string } = {},
): Promise<Game[] | null> {
  const service = host.ai;
  const search = options.search !== false;
  const wanted = options.games ?? AI_SEARCH_GAMES;
  if (service === undefined || typeof service.complete !== "function") return null;
  const selection = await oneGameOneRomOf(host);
  // Tailored only where there is a choice to tailor to: with 1G1R off every release suits.
  const tailored = options.tailored === true && selection.enabled;
  // The viewer is part of the key, since what each may see differs, and so is the 1G1R setting: changing
  // it changes which release each answer is.
  const key = `${options.viewer ?? ""}\u0000${query.trim().toLowerCase()}\u0000${(scope ?? []).join(",")}\u0000${selectionFingerprint(selection)}\u0000${wanted}\u0000${tailored}`;
  // Only a search is remembered: a background list is asked for once a month and wants a fresh answer.
  const held = search ? memo.get(key) : undefined;
  if (held !== undefined && Date.now() - held.at < MEMO_MS) return held.games;

  const platforms = (await catalogue.platforms()).filter((platform) => scope === undefined || scope.includes(platform.slug));
  const known = new Set(platforms.map((platform) => platform.slug));
  const started = Date.now();
  let answer: AiAnswer;
  try {
    answer = await service.complete({
      messages: [
        { role: "system", content: systemFor(wanted, tailored, !search) },
        {
          role: "user",
          content: JSON.stringify({
            request: query,
            platforms: platforms.map((platform) => ({ slug: platform.slug, name: platform.name })),
            ...(tailored ? { regions: readableRegions(selection), languages: selection.languages } : {}),
          }),
        },
      ],
      temperature: 0,
      maxTokens: 4096,
      timeoutMs: options.timeoutMs ?? AI_SEARCH_MS,
      ...(search ? { searchQuery: query } : {}),
    });
  } catch (caught) {
    // No model in Ether is a choice, not a fault: a search is searched as typed, and a list's caller waits.
    if (noModel(caught)) {
      if (search) return null;
      throw caught;
    }
    console.log(`[ai] ${search ? "search" : "list"} ${JSON.stringify(query.slice(0, 80))}: ${caught instanceof Error ? caught.message.slice(0, 120) : String(caught)} after ${Date.now() - started} ms`);
    return null;
  }
  const parsed = parse(answer);
  const asked = parsed ?? [];
  const answeredAt = Date.now();
  const games: Game[] = [];
  const seen = new Set<number>();
  for (const { title, platform } of asked) {
    if (Date.now() - answeredAt > (search ? AI_LOOKUP_MS : AI_LIST_LOOKUP_MS)) break;
    const slugs = known.has(platform) ? [platform] : scope;
    const page = await catalogue.page({ search: title, ...(slugs === undefined ? {} : { platformSlugs: slugs }), offset: 0, limit: 24 });
    const game = best(title, page.items, selection, !search);
    if (game !== null && !seen.has(game.id) && (!tailored || suitsSelection(game.title, selection))) {
      seen.add(game.id);
      games.push(game);
    }
  }
  console.log(
    `[ai] ${search ? "search" : "list"} ${JSON.stringify(query.slice(0, 80))}: ${asked.length} games named in ${answeredAt - started} ms, ` +
      `${games.length} found in ${Date.now() - answeredAt} ms`,
  );
  // A list may have no games: that is an answer, kept like any other. A search with none is searched as before.
  if (parsed === null || (search && asked.length === 0)) return null;
  if (search) {
    if (memo.size >= 64) memo.delete(memo.keys().next().value!);
    memo.set(key, { at: Date.now(), games });
  }
  return games;
}

/** A page of a question's answer, then the ordinary search's results not already in it. */
export async function questionPage(
  host: Host,
  catalogue: Catalogue,
  { viewer, ...options }: { viewer: string; search: string; platformSlug?: string; platformSlugs?: string[]; offset: number; limit: number },
): Promise<Page | null> {
  const scope = options.platformSlugs ?? (options.platformSlug ? [options.platformSlug] : undefined);
  const answered = await askForGames(host, catalogue, options.search, scope, { viewer });
  if (answered === null || answered.length === 0) return null;
  const plain = await catalogue.page({ ...options, offset: 0, limit: Math.max(options.offset + options.limit, 50) });
  const ids = new Set(answered.map((game) => game.id));
  const all = [...answered, ...plain.items.filter((game) => !ids.has(game.id))];
  return {
    items: all.slice(options.offset, options.offset + options.limit),
    total: answered.length + Math.max(0, plain.total - plain.items.filter((game) => ids.has(game.id)).length),
  };
}
