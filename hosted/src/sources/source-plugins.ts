// PROTOTYPE. Copies from the source plugins the owner installed, through Ether's own category search
// (`contributes.source.search`, lookup types "rom", "chd", "bios" and "held"). This plugin names no source:
// it asks Ether, and Ether asks whichever source plugin declares the category and the lookup.
//
// A copy is a lazy release whose one file is the game (or `<archive>/<member>`), or a torrent whose release
// name is the file's path in it. While the source plugin is still getting it, Ether says so, and this plugin
// answers pending with no job of its own. Every copy declares the catalogue's digests.

import { utf8Encode } from "./bytes.ts";
import { spinWait, type Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { RememberedParse } from "../remembered.ts";
import type { Part } from "../intake/resolve.ts";

type Ref = { plugin: string; id: string };
export type Candidate = { title?: string; size?: number; infoHash?: string; magnet?: string; indexer?: string; pluginRelease?: Ref };
type Listed = { started?: boolean; candidates?: Array<{ files?: Array<{ path?: string; size?: number }> }> };
type Resolve = (query: Record<string, unknown>) => unknown;
export type Asked = { platformSlug: string; title: string; part: Part; what?: "rom" | "chd" | "quicker" | "whole" | "bios"; size?: number; set?: { name: string; of: number } };

export const resolver = (host: Host): Resolve | undefined => (host.sources as unknown as { resolve: Resolve } | undefined)?.resolve.bind(host.sources);
const byteLength = (text: string): number => utf8Encode(text).length;
/** A lookup field's text within Ether's 256 bytes. */
const cut = (text: string): string => { let out = text; while (byteLength(out) > 250) out = out.slice(0, -1); return out; };

/** `Game.zip/Game.sfc` as its archive and member; a plain path as itself. */
export function splitMember(path: string): { file: string; member?: string } {
  const at = /^(.*?\.(?:zip|7z|rar))\/(.+)$/i.exec(path);
  return at === null ? { file: path } : { file: at[1]!, member: at[2]! };
}

function searchOf(game: Asked, timeoutMs: number): Record<string, unknown> {
  const { part, platformSlug, title } = game;
  const digests = [part.sha1, ...(part.alt ?? [])].filter(Boolean).slice(0, 5).join(",");
  return {
    kind: "indexer_search", query: `${title || part.rom} file`, category: "1000", firstResults: true, timeoutMs,
    lookup: { type: game.what ?? "rom", fields: {
      platform: platformSlug, title: cut(title), file: cut(part.rom), check: `${part.size ?? ""}:${part.crc32}:${digests}`,
      ...(game.set === undefined ? { ...(game.size ? { of: String(game.size) } : {}), ...(part.kind ? { kind: part.kind } : {}), ...(part.sets?.length ? { sets: cut(part.sets.join(",")) } : {}) } : { set: cut(game.set.name), of: String(game.set.of), ...(part.kind ? { kind: part.kind } : {}), ...(part.sets?.length ? { sets: cut(part.sets.join(",")) } : {}) }),
    } },
  };
}

export const NO_SOURCE_PLUGIN = "No source plugin is installed, so there is nowhere to get this game from.";

let sourcePlugins: { at: number; ids: string[] } | null = null;
/**
 * One search of the source plugins alone. Ether names every indexer that answered, so the first search
 * finds which are plugins, and the ones after it do not wait for the owner's other indexers.
 */
async function ask(host: Host, query: Record<string, unknown>): Promise<Candidate[]> {
  const only = sourcePlugins !== null && Date.now() - sourcePlugins.at < 10 * 60_000 ? sourcePlugins.ids : [];
  const found = (await resolver(host)?.({ ...query, ...(only.length > 0 ? { onlyIndexers: only } : {}) })) as { candidates?: Candidate[]; indexers?: Array<{ indexerId?: string; status?: string }> } | undefined;
  const ids = (found?.indexers ?? []).map((each) => each.indexerId ?? "").filter((each) => each.startsWith("plugin:"));
  if (ids.length > 0 && only.length === 0) sourcePlugins = { at: Date.now(), ids };
  if ((found?.candidates ?? []).length === 0) console.log(`[ask0] ${String(query.query)}: ${JSON.stringify(found).slice(0, 400)}`);
  return found?.candidates ?? [];
}
export async function candidatesOf(host: Host, game: Asked, timeoutMs: number): Promise<Candidate[]> { return await ask(host, searchOf(game, timeoutMs)); }
// A source plugin that has nothing answers with no files; a call that fails is a busy or slow one, asked again.
export async function listed(host: Host, candidate: Candidate): Promise<{ file: { path: string; size?: number } | null; started: boolean }> {
  const got = (await (async () => await resolver(host)!({ kind: "release_files", candidate }))().catch((caught: unknown) => { console.log(`[files] ${candidate.title}: ${String((caught as { message?: unknown })?.message ?? caught).slice(0, 200)}`); return { started: true }; })) as Listed;
  const file = got.candidates?.[0]?.files?.[0];
  return { file: file?.path === undefined ? null : { path: file.path, ...(file.size ? { size: file.size } : {}) }, started: got.started === true };
}

export type Readiness = "ready" | "started" | "none";

const SET_ASKED_FOR_MS = 10 * 60_000;

/** The set's files as the `set` lookup's fields: `name|size|crc32|sha1`, as many to a field and to a call as fit. */
export function setFields(files: readonly Part[]): string[][] {
  const texts: string[] = [];
  for (const file of files) {
    const text = [file.rom, file.size ?? "", file.crc32, file.sha1].join("|");
    const last = texts[texts.length - 1];
    if (last !== undefined && byteLength(`${last}||${text}`) <= 250) texts[texts.length - 1] = `${last}||${text}`;
    else texts.push(text);
  }
  const calls: string[][] = [];
  for (let at = 0; at < texts.length; at += 4) calls.push(texts.slice(at, at + 4));
  return calls;
}

/**
 * Whether a source plugin can serve every file of a set. The files are named to it first, once, over as
 * many calls as that takes; from then on one question answers for the whole set.
 */
export async function setReadiness(host: Host, platformSlug: string, title: string, name: string, files: readonly Part[], deadlineAt: number): Promise<Readiness> {
  if (resolver(host) === undefined || files.length === 0) return "none";
  const key = `setasked:v1:${platformSlug}:${name}`;
  const calls = setFields(files);
  let known: { next: number; at: number; candidate?: Candidate } = { next: 0, at: Date.now() };
  try { known = (JSON.parse((await host.kv.get(key)) ?? "null") as typeof known | null) ?? known; } catch { /* asked anew */ }
  if (known.next < calls.length || known.candidate === undefined) {
    const first = files[0]!;
    const of = cut([files.length, first.kind ?? "", (first.sets ?? []).join(",")].join("|"));
    for (; known.next < calls.length; known.next += 1) {
      if (Date.now() + 1_500 > deadlineAt) break;
      const fields = { platform: platformSlug, title: cut(title), set: cut(name), of, ...Object.fromEntries(calls[known.next]!.map((text, at) => [`f${at}`, text])) };
      const found = (await ask(host, { kind: "indexer_search", query: name, category: "1000", firstResults: true, timeoutMs: Math.max(1_000, deadlineAt - Date.now()), lookup: { type: "set", fields } })).find((each) => each.pluginRelease !== undefined);
      if (found === undefined) return "none";
      known.candidate = found;
    }
    known.at = Date.now();
    await host.kv.put(key, JSON.stringify(known));
    if (known.next < calls.length) return "started";
  }
  const got = await listed(host, known.candidate!);
  if (got.started) return "started";
  if (got.file !== null) return "ready";
  // A source plugin forgets what it was asked long ago: the files are named to it again.
  await host.kv.delete(key);
  return Date.now() - known.at > SET_ASKED_FOR_MS ? "started" : "none";
}

/** A file from a source plugin put in this plugin's own cache, waiting while it is got; or why not. */
export async function fetchFromSources(host: Host, game: Asked, until: number): Promise<{ ref: string; size: number; sha1: string } | { reason: string }> {
  if (resolver(host) === undefined) return { reason: "No source plugin can be asked." };
  const candidate = (await candidatesOf(host, game, Math.max(1_000, Math.min(9_000, until - Date.now())))).find((each) => each.pluginRelease !== undefined);
  if (candidate === undefined) return { reason: "No installed source plugin has it." };
  for (;;) {
    const got = await listed(host, candidate);
    if (got.file !== null) {
      const kept = await host.http.fetchToCache({ release: candidate.pluginRelease, file: got.file.path, libraryKey: LIBRARY_KEY, name: game.part.rom, timeoutMs: Math.max(1_000, until - Date.now()) } as never);
      if (game.what !== "whole" && game.part.sha1 && ![game.part.sha1, ...(game.part.alt ?? [])].includes(kept.sha1.toLowerCase())) return { reason: "The copy a source plugin gave has another checksum." };
      return { ref: kept.blob, size: kept.size, sha1: kept.sha1.toLowerCase() };
    }
    if (!got.started) return { reason: "The source plugin could not get it." };
    if (Date.now() + 2_000 > until) return { reason: "The source plugin is still getting it." };
    spinWait(1_500);
  }
}

const HELD_FOR_MS = 6 * 60 * 60_000;
const heldMemo = new Map<string, { at: number; files: Map<string, number> }>();

/** Whether any source plugin is installed: a search names every indexer that answered it. */
export async function anySourcePlugin(host: Host): Promise<boolean> {
  if (sourcePlugins === null) await ask(host, { kind: "indexer_search", query: "held", category: "1000", firstResults: true, timeoutMs: 3_000, lookup: { type: "held", fields: { what: "none", page: "0" } } }).catch(() => []);
  return sourcePlugins !== null;
}

/** What a platform's copied index came from (`intake/source-index.ts`): the sets it may be served whole from, and its files. */
export interface Shelf { at: number; reading?: boolean; trusted: string[]; minerva: string[]; download?: number; files: Record<string, string> }
const shelves = new RememberedParse((raw: string): Shelf | null => { try { return JSON.parse(raw) as Shelf | null; } catch { return null; } });
const shelfKey = (slug: string): string => `source-index:v1:${slug}`;
export async function readShelf(host: Host, slug: string): Promise<Shelf | null> { const raw = await host.kv.get(shelfKey(slug)); return raw === null || raw === undefined ? null : shelves.of(slug, raw); }
export async function writeShelf(host: Host, slug: string, shelf: Shelf): Promise<void> { await host.kv.put(shelfKey(slug), JSON.stringify(shelf)); }

/** One held release and all its files, "reading" while it is being read, or null when no source plugin has it. */
export async function heldRelease(host: Host, what: string, platformSlug: string): Promise<{ candidate: Candidate; files: Array<{ path: string; size?: number }> } | "reading" | null> {
  if (resolver(host) === undefined) return null;
  const found = await ask(host, { kind: "indexer_search", query: `held ${what} ${platformSlug}`, category: "1000", firstResults: true, timeoutMs: 8_000, lookup: { type: "held", fields: { what, page: "0", platform: platformSlug } } });
  const candidate = found.find((each) => each.pluginRelease !== undefined);
  if (candidate === undefined) return null;
  const got = (await resolver(host)!({ kind: "release_files", candidate })) as Listed;
  if (got.started) return "reading";
  return { candidate, files: (got.candidates?.[0]?.files ?? []).flatMap((file) => (file.path === undefined ? [] : [{ path: file.path }])) };
}

/** Every row a source plugin lists of a kind, or null while it is being read, or when none answers. */
export async function heldRows(host: Host, what: string, platformSlug: string): Promise<Array<{ path: string; size?: number }> | null> {
  const rows: Array<{ path: string; size?: number }> = [];
  try {
    for (let page = 0; resolver(host) !== undefined && page < 60; page += 1) {
      const found = await ask(host, { kind: "indexer_search", query: `held ${what} ${platformSlug} ${page}`, category: "1000", firstResults: true, timeoutMs: 8_000, lookup: { type: "held", fields: { what, page: String(page), ...(platformSlug ? { platform: platformSlug } : {}) } } });
      const candidate = found.find((each) => each.pluginRelease !== undefined);
      if (candidate === undefined) return null;
      const got = (await resolver(host)!({ kind: "release_files", candidate })) as Listed;
      if (got.started) return null;
      const files = got.candidates?.[0]?.files ?? [];
      for (const file of files) if (file.path !== undefined) rows.push({ path: file.path, ...(file.size ? { size: file.size } : {}) });
      if (files.length < 2_000) break;
    }
  } catch (caught) {
    console.log(`[held] ${what} ${platformSlug}: ${String((caught as { message?: unknown })?.message ?? caught).slice(0, 200)}`);
    return null;
  }
  console.log(`[held] ${what} ${platformSlug}: ${rows.length}`);
  return rows;
}

/** What the source plugins hold of a kind, by SHA-1: asked for the platform at once. */
export async function heldBySources(host: Host, what: "bios", platformSlug = ""): Promise<Map<string, number>> {
  const key = `${what}:${platformSlug}`;
  const memo = heldMemo.get(key);
  if (memo !== undefined && Date.now() - memo.at < (memo.files.size > 0 ? HELD_FOR_MS : 60_000)) return memo.files;
  const files = new Map((await heldRows(host, what, platformSlug) ?? []).map(({ path, size }) => [path, size ?? 0]));
  heldMemo.set(key, { at: Date.now(), files });
  return files;
}
