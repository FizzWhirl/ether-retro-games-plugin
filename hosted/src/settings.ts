// Reading this plugin's settings, in one place.
//
// Ether's settings page does not render JSON Schema. Its documented shape is a list of fields, here
// in `groups`, and `settings.get()` answers those keys directly, flat. `internal/plugins/
// settings_public.go` walks JSON-Schema `properties` only for defaults and secrets — it never renders
// them — which is why a nested schema once produced one `[object Object]` text box per section. So
// every setting is one flat key, declared in `settings.schema.json` and read here by that key.
//
// ## The 1G1R lists
//
// The region and language preferences are `orderedList` fields (`oneGameOneRomRegionOrder`,
// `oneGameOneRomLanguages`) whose value is an array. Each name in them is checked against the
// title parser's tokens (`settingsErrors`), because an unknown one is otherwise silently ignored.

import { BEST_SELLING_PLATFORMS } from "./sources/platform-order.ts";
// @full-only
import { PSN_PLATFORM } from "./sources/psn.ts";
// @end-full
import { RA_PLAYERS, RA_USERNAME, raPlayersProblem, raUsernameProblem } from "./sources/ra-players.ts";
import { LISTED_KINDS, type ReleaseKind } from "./sources/release-kinds.ts";
import { LANGUAGE_TOKENS, REGION_TOKENS } from "./sources/titles.ts";

/** A settings document, however this host hands it over. */
export type SettingsDocument = Record<string, unknown>;

/** A boolean, or `fallback` when absent or not a boolean. */
function booleanOr(document: SettingsDocument, key: string, fallback: boolean): boolean {
  const value = document[key];
  return typeof value === "boolean" ? value : fallback;
}

/** Trimmed text, or "" when absent or not text. */
function text(document: SettingsDocument, key: string): string {
  const value = document[key];
  return typeof value === "string" ? value.trim() : "";
}

/** A comma-separated string or an array of strings, as trimmed non-empty entries. */
function entriesOf(value: unknown): string[] {
  const raw = Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : typeof value === "string"
      ? value.split(",")
      : [];
  return raw.map((entry) => entry.trim()).filter((entry) => entry !== "");
}


/** The source toggles, the source key each one turns on, and the one platform a source is for, if it is. */
export const SOURCE_TOGGLES: ReadonlyArray<{ flat: string; key: string; platform?: string }> = [
  // @full-only
  { flat: "sourceArchiveOrg", key: "archive_org" },
  { flat: "sourceRRoms", key: "rroms" },
  { flat: "sourceNoPayStation", key: "nopaystation", platform: PSN_PLATFORM },
  // @end-full
  { flat: "sourceTic80", key: "tic80", platform: "tic-80" },
  // @full-only
  { flat: "sourceMinerva", key: "minerva" },
  // @end-full
];

/** How long Ether holds a device's download while the file is prepared, in minutes. */
export const DOWNLOAD_WAIT_KEY = "downloadWaitMinutes";
/** Ether's own ceiling on a held download (`frontendadapter.maxDownloadWait`, 1800 s). */
export const MAX_DOWNLOAD_WAIT_MINUTES = 30;

/** How many routine language-model calls a day the plugin may make (`intake/ai.ts`, `aiCallsToday`). */
export const AI_CALLS_PER_DAY_KEY = "aiCallsPerDay";
/**
 * The default: a backstop over the themed lists (each monthly), enough to fill the 34 of a new install
 * (ten collections and 24 main platforms) on its first day, with some to spare for calls not answered.
 * Unbounded, routine model work once ran at Ether's 20 a minute for as long as its queue lasted
 * (measured live, 2026-11-30: it spent the owner's provider balance). A viewer's search is not counted.
 */
export const DEFAULT_AI_CALLS_PER_DAY = 50;
export const MAX_AI_CALLS_PER_DAY = 500;

/** The 1G1R list fields. */
export const REGION_ORDER_KEY = "oneGameOneRomRegionOrder";
export const LANGUAGES_KEY = "oneGameOneRomLanguages";
/** Leave out the games with no release in the owner's regions or languages (`OneGameOneRom.readableOnly`). */
export const READABLE_ONLY_KEY = "oneGameOneRomReadableOnly";
/** Prefer an official release to a fan translation in a preferred language (`OneGameOneRom.preferOfficial`). */
export const PREFER_OFFICIAL_KEY = "oneGameOneRomPreferOfficial";
/** Let a complete edition stand for the games it holds (`OneGameOneRom.preferComplete`). */
export const PREFER_COMPLETE_KEY = "oneGameOneRomPreferComplete";


/** The kinds of release listed beyond plain games: a `multiSelect` of `ReleaseKind`s (`LISTED_KINDS`). */
export const LISTED_KINDS_KEY = "listedKinds";
/**
 * The platforms the catalogue does not import or list: a `multiSelect` of slugs, none by default.
 * Stored as the ones left out, not the ones kept, so a platform a later version adds is kept (ADR-0097).
 */
export const PLATFORMS_LEFT_OUT_KEY = "platformsLeftOut";
/** The indexers left out of a play's search: a `multiSelect` of Ether's indexer ids, offered by `/ether/options/indexerSkip`. */
export const INDEXER_SKIP_KEY = "indexerSkip";
/** The language model's collections: a `rows` field of `{name, ask}`, seeded with `DEFAULT_AI_COLLECTIONS`. */
export const AI_COLLECTIONS_KEY = "aiCollections";
/** Which platforms get an "Essential …" collection: none, main platforms, or a custom list. */
export const AI_ESSENTIALS_KEY = "aiCollectionsEssentials";
/** Custom platforms chosen for "Essential …" collections when `aiCollectionsEssentials` is `"custom"`. */
export const AI_ESSENTIAL_PLATFORMS_KEY = "aiCollectionsEssentialPlatforms";

export type AiEssentialsMode = "none" | "main" | "custom";

/** The platforms of `aiCollectionsEssentials: "main"`: the consoles and handhelds that sold best, and arcade. */
export const MAIN_ESSENTIAL_PLATFORMS: readonly string[] = [...BEST_SELLING_PLATFORMS, "arcade"];

/**
 * Every key this plugin reads from settings; the schema declares each of them.
 */
export const SETTINGS_KEYS: readonly string[] = [
  ...SOURCE_TOGGLES.map((toggle) => toggle.flat),
  // @full-only
  "archiveOrgUsername",
  "archiveOrgPassword",
  // @end-full
  "igdbClientId",
  "igdbClientSecret",
  "raApiKey",
  RA_USERNAME,
  RA_PLAYERS,
  "oneGameOneRomEnabled",
  READABLE_ONLY_KEY,
  PREFER_OFFICIAL_KEY,
  PREFER_COMPLETE_KEY,
  REGION_ORDER_KEY,
  LANGUAGES_KEY,
  AI_COLLECTIONS_KEY,
  AI_ESSENTIALS_KEY,
  AI_ESSENTIAL_PLATFORMS_KEY,
  INDEXER_SKIP_KEY,
  DOWNLOAD_WAIT_KEY,
  AI_CALLS_PER_DAY_KEY,
  LISTED_KINDS_KEY,
  PLATFORMS_LEFT_OUT_KEY,
];

/**
 * The platforms the owner left out; none when absent. A platform left out is not imported, its games
 * leave Ether's library, and the RomM API does not list it. Every other platform is kept, including
 * one a later version adds after the owner saved (ADR-0097).
 */
export function leftOutPlatforms(document: SettingsDocument): Set<string> {
  return new Set(entriesOf(document[PLATFORMS_LEFT_OUT_KEY]));
}

/**
 * The kinds of release the owner keeps in the catalogue: each switch, or its default when absent
 * (`LISTED_KINDS`), so a host that drops defaults still lists what the drawer shows.
 */
export function listedKinds(document: SettingsDocument): Set<ReleaseKind> {
  const value = document[LISTED_KINDS_KEY];
  if (value === undefined || value === null) return new Set(LISTED_KINDS.filter((entry) => entry.listed).map((entry) => entry.kind));
  const chosen = new Set(entriesOf(value));
  return new Set(LISTED_KINDS.filter((entry) => chosen.has(entry.kind)).map((entry) => entry.kind));
}


/**
 * The region names a preference may use: the tokens titles are parsed with (`REGION_TOKENS`), in
 * the capitalisation No-Intro and Redump write them. The schema's options are this list.
 */
export const REGION_NAMES: readonly string[] = [...REGION_TOKENS].map((token) =>
  token === "usa" || token === "uk" ? token.toUpperCase() : token.replace(/\b[a-z]/g, (letter) => letter.toUpperCase()),
);

/** The language codes a preference may use (`LANGUAGE_TOKENS`, as DATs write them: `En`). */
export const LANGUAGE_CODES: readonly string[] = [...LANGUAGE_TOKENS];

/**
 * The source keys this operator has enabled. A toggle that is absent is **on**: the schema
 * defaults every source to true, and a host that drops defaults would otherwise silently disable
 * everything. A source for one platform is off while that platform is left out (`idleSources`).
 */
export function enabledSources(document: SettingsDocument): string[] {
  const idle = idleSources(document);
  return SOURCE_TOGGLES.filter((toggle) => booleanOr(document, toggle.flat, true) && !idle.has(toggle.key)).map((toggle) => toggle.key);
}

/** The sources with nothing to do, on or off: each is for one platform, and the owner left it out. */
export function idleSources(document: SettingsDocument): Set<string> {
  const leftOut = leftOutPlatforms(document);
  return new Set(SOURCE_TOGGLES.filter(({ platform }) => platform !== undefined && leftOut.has(platform)).map(({ key }) => key));
}

/** Whether Minerva can answer: its own switch, and the r-Roms megathread's, which names its collections. */
// @full-only
export function minervaOn(enabled: readonly string[]): boolean {
  return enabled.includes("minerva") && enabled.includes("rroms");
}

// @end-full
/** The Internet Archive account's email address, or "" for none. */
// @full-only
export function archiveUsername(document: SettingsDocument): string {
  return text(document, "archiveOrgUsername");
}

// @end-full
/**
 * The 1G1R block in the shape `selectionFrom` reads. Built as a nested object because that is what
 * the selector takes; the flat settings are a presentation concern and must not leak into ranking.
 */
export function oneGameOneRomSettings(document: SettingsDocument): {
  enabled: unknown;
  readableOnly: unknown;
  preferOfficial: unknown;
  preferComplete: unknown;
  regions: string[];
  languages: string[];
  listed: ReleaseKind[];
} {
  return {
    enabled: document.oneGameOneRomEnabled,
    // The kinds of release the owner lists act at publish, with 1G1R on or off (ADR-0076).
    listed: [...listedKinds(document)],
    readableOnly: document[READABLE_ONLY_KEY],
    preferOfficial: document[PREFER_OFFICIAL_KEY],
    preferComplete: document[PREFER_COMPLETE_KEY],
    regions: entriesOf(document[REGION_ORDER_KEY]),
    languages: entriesOf(document[LANGUAGES_KEY]),
  };
}

/** The most collections an owner may list, and the longest name and request: each is one model call a month. */
export const MAX_AI_THEMES = 30;
export const MAX_AI_NAME_CHARS = 60;
export const MAX_AI_THEME_CHARS = 120;

/** One collection the owner keeps: the shelf's name, and what the model is asked (the name when empty). */
export interface AiCollectionRow {
  name: string;
  ask: string;
}

/** The ready-made collections, and the schema's default for `aiCollections` (a test holds the two equal). */
export const DEFAULT_AI_COLLECTIONS: readonly AiCollectionRow[] = [
  { name: "Couch co-op classics", ask: "acclaimed simultaneous local co-op campaign or arcade games for 2+ players (not turn-taking or versus-only)" },
  { name: "Great RPGs", ask: "the greatest, most acclaimed role-playing games across retro consoles and handhelds" },
  { name: "Best platformers", ask: "the best, most acclaimed 2D and 3D platform games across retro consoles and handhelds" },
  { name: "Hidden gems", ask: "critically acclaimed cult-classic and overlooked retro games that are genuinely fun to play today" },
  { name: "Finish in an evening", ask: "acclaimed retro games that can be beaten from start to finish in 1 to 4 hours in a single sitting (no long RPGs)" },
  { name: "Great for kids", ask: "acclaimed, accessible, family-friendly retro games suitable for children" },
  { name: "Puzzle favourites", ask: "the best, most addictive retro puzzle games" },
  { name: "Racing greats", ask: "the best, most acclaimed arcade and simulation retro racing games" },
  { name: "Shoot 'em up essentials", ask: "the best, most acclaimed retro shoot 'em ups across arcade and home consoles" },
  { name: "Scary games", ask: "the best, most acclaimed retro survival horror and atmospheric scary games" },
];

/** A `rows` value's entries as `{name, ask}`, or null when it is not a list of rows. */
function collectionRows(value: unknown): AiCollectionRow[] | null {
  if (!Array.isArray(value)) return null;
  const rows: AiCollectionRow[] = [];
  for (const row of value) {
    if (typeof row !== "object" || row === null || Array.isArray(row)) return null;
    const { name, ask } = row as { name?: unknown; ask?: unknown };
    rows.push({ name: typeof name === "string" ? name.trim() : "", ask: typeof ask === "string" ? ask.trim() : "" });
  }
  return rows;
}

/**
 * The owner's language-model collections (`intake/ai-collections.ts`), in their order, and whether to
 * add an "Essential …" one per large platform. Absent is the ready-made list; a row with no request
 * asks for its name, and one with neither, or a repeat, is dropped.
 */
export function aiCollectionSettings(document: SettingsDocument): {
  collections: AiCollectionRow[];
  essentials: AiEssentialsMode;
  essentialPlatforms: string[];
} {
  const rows: readonly AiCollectionRow[] = collectionRows(document[AI_COLLECTIONS_KEY]) ?? DEFAULT_AI_COLLECTIONS;
  const seen = new Set<string>();
  const collections: AiCollectionRow[] = [];
  for (const row of rows) {
    const name = (row.name || row.ask).slice(0, MAX_AI_NAME_CHARS);
    const ask = (row.ask || row.name).slice(0, MAX_AI_THEME_CHARS);
    if (ask === "" || seen.has(ask.toLowerCase())) continue;
    seen.add(ask.toLowerCase());
    collections.push({ name: name.charAt(0).toUpperCase() + name.slice(1), ask });
    if (collections.length >= MAX_AI_THEMES) break;
  }
  const rawMode = document[AI_ESSENTIALS_KEY];
  const essentials: AiEssentialsMode = rawMode === "main" || rawMode === "custom" ? rawMode : "none";
  const essentialPlatforms = [...new Set(entriesOf(document[AI_ESSENTIAL_PLATFORMS_KEY]).map((slug) => slug.toLowerCase()))];
  return { collections, essentials, essentialPlatforms };
}

/**
 * The indexers a play leaves out (`providers/indexers.ts`, `skipIndexers`): ids or names, as Ether
 * matches them. Every other indexer Ether has is searched, including ones added later.
 */
export function indexerSkip(document: SettingsDocument): string[] {
  return entriesOf(document[INDEXER_SKIP_KEY]);
}

function isDailyCalls(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_AI_CALLS_PER_DAY;
}

/** The owner's daily limit on routine model calls; 0 turns routine model work off. */
export function aiCallsPerDay(document: SettingsDocument): number {
  const value = document[AI_CALLS_PER_DAY_KEY];
  return isDailyCalls(value) ? value : DEFAULT_AI_CALLS_PER_DAY;
}

/** Whether `value` is a whole number of minutes Ether would honour as given. */
function isWaitMinutes(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= MAX_DOWNLOAD_WAIT_MINUTES;
}

/**
 * The wait to put on a download ticket, in seconds; 0 means none, which is Ether's ordinary 18 s
 * (ether#887, ADR-0054). Absent or unreadable is the most Ether allows: Grout never retries a 503, so
 * a shorter default would fail downloads the owner did nothing to shorten. The owner lowers it to sit
 * under a reverse proxy's timeout, since Ether sends nothing while it waits.
 */
export function downloadWaitSeconds(document: SettingsDocument): number {
  const value = document[DOWNLOAD_WAIT_KEY];
  // One rule with `/ether/configure` (`settingsErrors`): a value it would refuse is not half-read here.
  return (isWaitMinutes(value) ? value : MAX_DOWNLOAD_WAIT_MINUTES) * 60;
}

/** Entries of `value` that are not in `known` (case-insensitive), in the order given. */
function unknownEntries(value: unknown, known: readonly string[]): string[] {
  const lower = new Set(known.map((entry) => entry.toLowerCase()));
  return entriesOf(value).filter((entry) => !lower.has(entry.toLowerCase()));
}

/** A list field's value: an array of text, or (tolerated) comma-separated text. */
function isListValue(value: unknown): boolean {
  return typeof value === "string" || (Array.isArray(value) && value.every((entry) => typeof entry === "string"));
}

/**
 * Field errors for a proposed settings document, keyed by the field, as `/ether/configure` answers.
 * Since Ether v0.4.1 an edit is saved only when this is empty, so a refused value leaves the saved
 * one in place; the document carries secrets in plain (contract, "In the pin since `460655c6b`").
 *
 * Only what this plugin can check cheaply and locally: a wrong type here would otherwise surface much
 * later as a source that silently never loads. The password is a secret, so it may arrive as Ether's
 * "unchanged" sentinel; it is only required to be text.
 *
 * The region and language lists are checked against the names the plugin recognises, because an
 * unknown one (a typo, `US` for `USA`) is otherwise silently ignored.
 */
export function settingsErrors(document: SettingsDocument): Record<string, string> {
  const errors: Record<string, string> = {};
  const booleans = [...SOURCE_TOGGLES.map((toggle) => toggle.flat), "oneGameOneRomEnabled", READABLE_ONLY_KEY, PREFER_OFFICIAL_KEY, PREFER_COMPLETE_KEY];
  const rawEssentials = document[AI_ESSENTIALS_KEY];
  if (rawEssentials !== undefined && rawEssentials !== null && rawEssentials !== "none" && rawEssentials !== "main" && rawEssentials !== "custom") {
    errors[AI_ESSENTIALS_KEY] = "Choose None, Main platforms or Choose platforms.";
  }
  const essentialPlatforms = document[AI_ESSENTIAL_PLATFORMS_KEY];
  if (essentialPlatforms !== undefined && essentialPlatforms !== null && !isListValue(essentialPlatforms)) {
    errors[AI_ESSENTIAL_PLATFORMS_KEY] = "Choose platforms from the list.";
  }
  const platforms = document[PLATFORMS_LEFT_OUT_KEY];
  if (platforms !== undefined && platforms !== null && !isListValue(platforms)) errors[PLATFORMS_LEFT_OUT_KEY] = "Choose platforms from the list.";
  const skip = document[INDEXER_SKIP_KEY];
  if (skip !== undefined && skip !== null && !isListValue(skip)) errors[INDEXER_SKIP_KEY] = "Choose indexers from the list.";
  const kinds = document[LISTED_KINDS_KEY];
  if (kinds !== undefined && kinds !== null) {
    if (!isListValue(kinds)) errors[LISTED_KINDS_KEY] = "Choose from the list.";
    else {
      const unknown = unknownEntries(kinds, LISTED_KINDS.map((entry) => entry.kind));
      if (unknown.length > 0) errors[LISTED_KINDS_KEY] = `${unknown.join(", ")} cannot be listed. Choose from the list.`;
    }
  }
  const collections = document[AI_COLLECTIONS_KEY];
  if (collections !== undefined && collections !== null) {
    const rows = collectionRows(collections);
    if (rows === null) errors[AI_COLLECTIONS_KEY] = "Enter a list of collections.";
    else if (rows.length > MAX_AI_THEMES) errors[AI_COLLECTIONS_KEY] = `Keep to ${MAX_AI_THEMES} collections or fewer.`;
    else if (rows.some((row) => row.name.length > MAX_AI_NAME_CHARS)) errors[AI_COLLECTIONS_KEY] = `Keep each name to ${MAX_AI_NAME_CHARS} characters or fewer.`;
    else if (rows.some((row) => row.ask.length > MAX_AI_THEME_CHARS)) errors[AI_COLLECTIONS_KEY] = `Keep each request to ${MAX_AI_THEME_CHARS} characters or fewer.`;
  }
  for (const key of booleans) {
    if (document[key] !== undefined && typeof document[key] !== "boolean") errors[key] = "Turn this on or off.";
  }
  if (document[DOWNLOAD_WAIT_KEY] !== undefined && document[DOWNLOAD_WAIT_KEY] !== null && !isWaitMinutes(document[DOWNLOAD_WAIT_KEY])) {
    errors[DOWNLOAD_WAIT_KEY] = `Enter a whole number from 0 to ${MAX_DOWNLOAD_WAIT_MINUTES}.`;
  }
  if (document[AI_CALLS_PER_DAY_KEY] !== undefined && document[AI_CALLS_PER_DAY_KEY] !== null && !isDailyCalls(document[AI_CALLS_PER_DAY_KEY])) {
    errors[AI_CALLS_PER_DAY_KEY] = `Enter a whole number from 0 to ${MAX_AI_CALLS_PER_DAY}.`;
  }
  // @full-only
  const texts = ["archiveOrgUsername", "archiveOrgPassword", "igdbClientId", "igdbClientSecret", "raApiKey", RA_USERNAME];
  // @end-full
  // @marketplace const texts = ["igdbClientId", "igdbClientSecret", "raApiKey", RA_USERNAME];
  for (const key of texts) {
    if (document[key] !== undefined && typeof document[key] !== "string") errors[key] = "Enter text.";
  }
  for (const [key, known, what, examples] of [
    [REGION_ORDER_KEY, REGION_NAMES, "region", "USA, Europe, Japan"],
    [LANGUAGES_KEY, LANGUAGE_CODES, "language code", "En, Fr, De, Ja"],
  ] as const) {
    const value = document[key];
    if (value === undefined || value === null) continue;
    if (!isListValue(value)) {
      errors[key] = "Choose from the list.";
      continue;
    }
    const unknown = unknownEntries(value, known);
    if (unknown.length > 0) {
      errors[key] = `${unknown.join(", ")} ${unknown.length === 1 ? "is not a" : "are not"} ${what}${unknown.length === 1 ? "" : "s"} this plugin knows. Use ${what === "region" ? "names" : "codes"} such as ${examples}.`;
    }
  }
  // A RetroAchievements web API key is 32 letters and digits; anything else (a password, the
  // username, a key cut short by the paste) is refused here, where Ether v0.4.1 keeps the saved
  // value, rather than failing every achievement list later.
  const raKey = document.raApiKey;
  if (typeof raKey === "string" && raKey.trim() !== "" && !/^[A-Za-z0-9]{32}$/.test(raKey.trim())) {
    errors.raApiKey = "Enter the 32-character web API key from your RetroAchievements settings page.";
  }
  const raProblem = raUsernameProblem(document[RA_USERNAME]);
  if (raProblem !== null && errors[RA_USERNAME] === undefined) errors[RA_USERNAME] = raProblem;
  const peopleProblem = raPlayersProblem(document[RA_PLAYERS]);
  if (peopleProblem !== null) errors[RA_PLAYERS] = peopleProblem;
  // @full-only
  const username = text(document, "archiveOrgUsername");
  if (username !== "" && !username.includes("@")) errors.archiveOrgUsername = "Enter an email address.";
  // A half-filled pair cannot sign in; an email with an explicitly empty password is that half.
  if (username !== "" && document.archiveOrgPassword === "") {
    errors.archiveOrgPassword = "Enter the password for that email address.";
  }
  // @end-full
  return errors;
}

/** Read the document from a host, tolerating every way it can be absent. */
export async function readSettings(host: { settings?: { get(): unknown } }): Promise<SettingsDocument> {
  if (host.settings === undefined) return {};
  try {
    const raw = await host.settings.get();
    return typeof raw === "object" && raw !== null && !Array.isArray(raw) ? (raw as SettingsDocument) : {};
  } catch {
    return {};
  }
}
