// A survey of what the owner's indexers hold for the catalogue's later platforms (ADR-0044, step 7).
//
// Measure before offering: for a few games a platform, search every enabled indexer (Usenet and
// torrent) in the platform's console category, keep the results whose name carries the game's title,
// and list the best two without downloading them (`release_files`): an NZB's files come with exact
// sizes and a RAR set's members with whether they are stored. A release that holds a stored file of the
// catalogue's exact size is one Ether could prove and serve. Nothing is offered to a player here; the
// job only logs what it finds, one game a call.

import type { Catalogue } from "../catalogue.ts";
import type { Host } from "../host.ts";
import { extrasKey, titleBeforeTags } from "../sources/extras.ts";

/** Newznab console sub-categories, or the console category where there is none. */
export const CONSOLE_CATEGORIES: Readonly<Record<string, string>> = {
  ps3: "1080",
  wiiu: "1130",
  wii: "1030",
  xbox: "1040",
  psp: "1020",
  ps2: "1000",
  ngc: "1000",
};

const PER_PLATFORM = 3;
const LISTED = 2;
const SURVEY_KEY = "survey:v1:indexers";

interface Pick {
  slug: string;
  id: number;
}

interface SurveyState {
  picks: Pick[];
  at: number;
  found: string[];
}

interface Candidate {
  title?: string;
  size?: number;
  /** Ether's NZB reference (v0.3.22); set on a Usenet release, absent on a torrent. */
  nzbRef?: string;
  magnet?: string;
  infoHash?: string;
  indexer?: string;
}

interface Listed {
  files?: Array<{ path?: string; size?: number; sizeApproximate?: boolean; members?: Array<{ path?: string; size?: number; stored?: boolean }> }>;
}

type Resolve = (query: Record<string, unknown>) => unknown;

/** Whether a release's name carries every word of the game's title. */
export function namesGame(release: string, title: string): boolean {
  // An apostrophe is dropped, not spaced: scene names write `Drakes` for `Drake's`.
  const fold = (text: string) => extrasKey(text.replace(/['’]/g, ""));
  const want = fold(titleBeforeTags(title)).split(" ").filter((word) => word.length > 0);
  const have = new Set(fold(release).split(" "));
  return want.length > 0 && want.every((word) => have.has(word));
}

/** What in a listed release has the catalogue's exact size, and whether Ether could stream it. */
export function exactMatch(listed: Listed, size: number): string {
  for (const file of listed.files ?? []) {
    if (file.size === size) return `file ${file.path ?? "?"}${file.sizeApproximate ? " (size estimated)" : ""}`;
    for (const member of file.members ?? []) {
      if (member.size === size) return `member ${member.path ?? "?"}${member.stored ? " (stored)" : " (compressed: not streamable)"}`;
    }
  }
  return "";
}

/** How many files and members a listing held, and the one nearest the catalogue's size. */
export function describeListing(listed: Listed, size: number): string {
  const sizes: Array<{ name: string; size: number; approx: boolean }> = [];
  for (const file of listed.files ?? []) {
    sizes.push({ name: file.path ?? "?", size: file.size ?? 0, approx: file.sizeApproximate === true });
    for (const member of file.members ?? []) sizes.push({ name: `${file.path ?? "?"}/${member.path ?? "?"}`, size: member.size ?? 0, approx: false });
  }
  if (sizes.length === 0) return "nothing listed";
  sizes.sort((a, b) => Math.abs(a.size - size) - Math.abs(b.size - size));
  const near = sizes[0]!;
  return `${sizes.length} listed; nearest ${near.name.slice(-60)} ${near.size}${near.approx ? "~" : ""} vs ${size}`;
}

async function pick(catalogue: Catalogue, titles: (slug: string) => Promise<Array<{ id: number; title: string }> | null>): Promise<Pick[]> {
  const picks: Pick[] = [];
  for (const slug of Object.keys(CONSOLE_CATEGORIES)) {
    // The search titles carry no tags, so the region is read from the catalogue's own record.
    const list = ((await titles(slug)) ?? []).sort((a, b) => (a.title < b.title ? -1 : 1));
    let taken = 0;
    for (let at = 1; at < list.length && taken < PER_PLATFORM; at += Math.max(1, Math.floor(list.length / 40))) {
      const item = await catalogue.item(list[at]!.id);
      if (!item || item.parts.length !== 1 || !(item.parts[0]!.size > 0) || !/\((USA|Europe)/.test(item.title)) continue;
      picks.push({ slug, id: item.id });
      taken += 1;
      at += Math.floor(list.length / (PER_PLATFORM + 1));
    }
  }
  return picks;
}

/** One game of the survey a call; `done` once every pick is searched. */
export async function surveyStep(
  host: Host,
  catalogue: Catalogue,
  titles: (slug: string) => Promise<Array<{ id: number; title: string }> | null>,
): Promise<{ done: boolean; progress: string }> {
  const resolve = (host.sources as unknown as { resolve: Resolve } | undefined)?.resolve.bind(host.sources);
  if (resolve === undefined) return { done: true, progress: "no source search on this host" };
  const raw = await host.kv.get(SURVEY_KEY);
  let state: SurveyState = raw === null ? { picks: [], at: 0, found: [] } : (JSON.parse(raw) as SurveyState);
  if (state.picks.length === 0 || state.at >= state.picks.length) state = { picks: await pick(catalogue, titles), at: 0, found: [] };
  const next = state.picks[state.at];
  if (next === undefined) return { done: true, progress: "nothing to survey" };
  state.at += 1;
  const game = await catalogue.item(next.id);
  let line = `${next.slug} ${game?.title ?? next.id}: `;
  if (game) {
    const size = game.parts[0]!.size;
    let answer: { candidates?: Candidate[]; indexers?: Array<{ indexer?: string; status?: string; results?: number }> } = {};
    try {
      answer = (await resolve({ kind: "indexer_search", query: titleBeforeTags(game.title), category: CONSOLE_CATEGORIES[next.slug], timeoutMs: 25_000 })) as typeof answer;
    } catch (caught) {
      line += `search failed (${String((caught as { message?: unknown })?.message ?? caught).slice(0, 120)})`;
    }
    const all = answer.candidates ?? [];
    const named = all.filter((candidate) => namesGame(candidate.title ?? "", game.title));
    const indexers = (answer.indexers ?? []).map((status) => `${status.indexer}:${status.status}${status.results !== undefined ? `/${status.results}` : ""}`).join(" ");
    line += `${all.length} results [${indexers}], ${named.length} name it`;
    named.sort((a, b) => Math.abs((a.size ?? 0) - size) - Math.abs((b.size ?? 0) - size));
    for (const candidate of named.slice(0, LISTED)) {
      const kind = candidate.nzbRef ? "nzb" : "torrent";
      let match = "";
      try {
        const listed = (await resolve({ kind: "release_files", candidate })) as { candidates?: Listed[] };
        const first = listed.candidates?.[0] ?? {};
        match = exactMatch(first, size) || `no file of the catalogue's size (${describeListing(first, size)})`;
      } catch (caught) {
        match = `not listed (${String((caught as { message?: unknown })?.message ?? caught).slice(0, 80)})`;
      }
      line += `; ${kind} ${candidate.indexer ?? "?"} "${(candidate.title ?? "").slice(0, 70)}" → ${match}`;
      if (match.startsWith("file") || match.includes("(stored)")) state.found.push(`${next.slug} ${game.title}`);
    }
  }
  console.log(`[survey] ${line}`);
  await host.kv.put(SURVEY_KEY, JSON.stringify(state));
  const done = state.at >= state.picks.length;
  return {
    done,
    progress: `${state.at} of ${state.picks.length} games searched; ${state.found.length} with a release Ether could prove${done ? `: ${state.found.join(", ").slice(0, 600)}` : ""}`,
  };
}

/** The console categories the recent-releases survey reads, with what each is. */
export const RECENT_CATEGORIES: ReadonlyArray<[string, string]> = [
  ["1080", "PS3"],
  ["1130", "Wii U"],
  ["1030", "Wii"],
  ["1040", "Xbox"],
  ["1050", "Xbox 360"],
  ["1020", "PSP"],
  ["1010", "NDS"],
  ["1110", "3DS"],
  ["1000", "Console (all)"],
];

const RECENT_KEY = "survey:v1:recent";

/** The tags a release name carries that say what kind of dump it is. */
const FORMAT_WORDS = /\b(JB|ISO|XISO|WBFS|RVZ|NSP|XCI|CIA|DECRYPTED|ENCRYPTED|PROPER|REPACK|NTSC|PAL|USA|EUR|EUROPE|JPN|JAPAN|MULTI\d*|REDUMP|NOINTRO|NO-INTRO|DLC|UPDATE|PATCH|HOMEBREW)\b/gi;

/** One console category's newest releases a call: what they are, and inside two of them. */
export async function recentStep(host: Host): Promise<{ done: boolean; progress: string }> {
  const resolve = (host.sources as unknown as { resolve: Resolve } | undefined)?.resolve.bind(host.sources);
  if (resolve === undefined) return { done: true, progress: "no source search on this host" };
  const at = Number((await host.kv.get(RECENT_KEY)) ?? "0");
  const entry = RECENT_CATEGORIES[at];
  if (entry === undefined) {
    await host.kv.delete(RECENT_KEY);
    return { done: true, progress: `${RECENT_CATEGORIES.length} categories read` };
  }
  const [category, label] = entry;
  await host.kv.put(RECENT_KEY, String(at + 1));
  let answer: { candidates?: Candidate[]; indexers?: Array<{ indexer?: string; status?: string; results?: number }> } = {};
  try {
    answer = (await resolve({ kind: "indexer_search", query: "", category, timeoutMs: 25_000 })) as typeof answer;
  } catch (caught) {
    console.log(`[recent] ${label} (${category}): search failed (${String((caught as { message?: unknown })?.message ?? caught).slice(0, 120)})`);
    return { done: false, progress: `${at + 1} of ${RECENT_CATEGORIES.length} categories read` };
  }
  const all = answer.candidates ?? [];
  const usenet = all.filter((candidate) => candidate.nzbRef).length;
  const sizes = all.map((candidate) => candidate.size ?? 0).filter((size) => size > 0).sort((a, b) => a - b);
  const median = sizes.length > 0 ? Math.round(sizes[Math.floor(sizes.length / 2)]! / 1e6) : 0;
  const words = new Map<string, number>();
  const groups = new Map<string, number>();
  for (const candidate of all) {
    const title = candidate.title ?? "";
    for (const match of title.matchAll(FORMAT_WORDS)) words.set(match[1]!.toUpperCase(), (words.get(match[1]!.toUpperCase()) ?? 0) + 1);
    const group = /-([A-Za-z0-9]+)$/.exec(title.replace(/\.(nzb|rar|zip)$/i, ""))?.[1];
    if (group) groups.set(group, (groups.get(group) ?? 0) + 1);
  }
  const top = (map: Map<string, number>, n: number) => [...map.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k}:${v}`).join(" ");
  const indexers = (answer.indexers ?? []).map((status) => `${status.indexer}:${status.status}${status.results !== undefined ? `/${status.results}` : ""}`).join(" ");
  console.log(
    `[recent] ${label} (${category}): ${all.length} releases [${indexers}], ${usenet} Usenet; median ${median} MB; tags ${top(words, 10)}; groups ${top(groups, 8)}; e.g. ` +
      all.slice(0, 12).map((candidate) => `"${(candidate.title ?? "").slice(0, 60)}" ${Math.round((candidate.size ?? 0) / 1e6)}MB`).join(", "),
  );
  // Inside two Usenet releases: what kind of files a typical one holds.
  for (const candidate of all.filter((item) => item.nzbRef).slice(0, 2)) {
    try {
      const listed = (await resolve({ kind: "release_files", candidate })) as { candidates?: Listed[] };
      const files = listed.candidates?.[0]?.files ?? [];
      const kinds = new Map<string, number>();
      const inner: string[] = [];
      for (const file of files) {
        const ext = (file.path ?? "").split(".").pop()?.toLowerCase() ?? "";
        kinds.set(/^(r\d\d|\d{3})$/.test(ext) ? "rar-volume" : ext, (kinds.get(/^(r\d\d|\d{3})$/.test(ext) ? "rar-volume" : ext) ?? 0) + 1);
        for (const member of file.members ?? []) inner.push(`${member.path} ${Math.round((member.size ?? 0) / 1e6)}MB${member.stored ? " stored" : " compressed"}`);
      }
      console.log(`[recent] ${label} inside "${(candidate.title ?? "").slice(0, 60)}": ${files.length} files (${top(kinds, 6)}); members ${inner.slice(0, 4).join("; ") || "none listed"}`);
    } catch (caught) {
      console.log(`[recent] ${label} inside "${(candidate.title ?? "").slice(0, 60)}": not listed (${String((caught as { message?: unknown })?.message ?? caught).slice(0, 80)})`);
    }
  }
  return { done: false, progress: `${at + 1} of ${RECENT_CATEGORIES.length} categories read` };
}
