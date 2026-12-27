// A RomM client and Ether around one game, driven through the plugin's own `dispatch`: the listing a
// client reads, the download ticket it mints, Ether's resolve of that ticket and the job a pending
// answer starts. What `trusted.test.ts`, `minerva-whole.test.ts` and other download tests share.

import { dispatch } from "../plugin.ts";
import { platformId } from "../romm/payload.ts";
import { toBytes } from "../sources/bytes.ts";
import type { MemoryHost } from "./memory-host.ts";

/** A source as a test reads it from a resolve answer. */
export interface AnswerSource {
  id: string;
  pattern?: string;
  size?: number;
  sha1s?: string[];
  mime?: string;
  label?: string;
  blobRef?: string;
  release?: { file?: string; infoHash?: string; cachedOnly?: boolean };
}

/** A resolve answer as a test reads it. */
export interface ResolveAnswer {
  sources: AnswerSource[];
  pending?: boolean;
  reasons?: string[];
  label?: string;
  retryInMs?: number;
}

/** One game as Ether's resolve request names it: its title and its one file's hints. */
export interface ClientGame {
  id: number;
  title: string;
  part: { rom: string; sha1: string; crc32: string; size: number | null };
}

function bodyOf(response: { body: unknown }): unknown {
  return typeof response.body === "string" ? JSON.parse(response.body) : response.body;
}

/** The client for one platform's games: Argosy's agent (OkHttp's), or another client's such as Grout's (Go's). */
export function rommClient(platformSlug: string, agent = "okhttp/4.12.0") {
  const get = async (path: string) => await dispatch({ method: "GET", path, headers: { "User-Agent": agent } });
  const requestFor = (game: ClientGame, scoped: object) => ({
    item: { title: game.title, hints: { platformSlug, parts: [game.part] } },
    partIndex: 0,
    ...scoped,
  });
  const resolve = async (game: ClientGame, scoped: object = {}): Promise<ResolveAnswer> =>
    bodyOf(
      await dispatch({
        method: "POST",
        path: "/ether/v1/kinds/platform/resolve",
        headers: { "X-Ether-Deadline": new Date(Date.now() + 5_000).toISOString() },
        body: requestFor(game, scoped),
      }),
    ) as ResolveAnswer;
  const job = async (game: ClientGame, scoped: object = {}) =>
    bodyOf(await dispatch({ method: "POST", path: "/ether/job/prepare-item", body: requestFor(game, scoped) })) as { done?: boolean; progress?: string };
  return {
    get,
    resolve,
    job,
    /** The game's entry as the platform's listing gives it. */
    listed: async (game: { id: number }) =>
      (bodyOf(await get(`/api/roms?platform_ids=${platformId(platformSlug)}&limit=10`)) as { items: Array<Record<string, any>> }).items.find(
        (item) => item.id === game.id,
      )!,
    /** The ticket a client's download of `name` mints (its `source`, or none), then Ether's resolve of it. */
    async ticket(memory: MemoryHost, game: ClientGame, name: string): Promise<{ status: number; scoped: object; answer: ResolveAnswer }> {
      const response = await get(`/api/roms/${game.id}/content/${encodeURIComponent(name)}`);
      if (response.status !== 302) return { status: response.status, scoped: {}, answer: { sources: [] } };
      const source = memory.tickets.slice(-1)[0]?.source;
      const scoped = source === undefined ? {} : { source };
      return { status: 302, scoped, answer: await resolve(game, scoped) };
    },
    /** A download a client starts from the listing, through its job when the answer is pending, to the bytes. */
    async downloaded(memory: MemoryHost, game: ClientGame, name: string): Promise<{ bytes: Uint8Array | null; answer: ResolveAnswer; status: number; ran?: { done?: boolean; progress?: string } }> {
      const first = await this.ticket(memory, game, name);
      if (first.status !== 302) return { bytes: null, answer: first.answer, status: first.status };
      let answer = first.answer;
      let ran: { done?: boolean; progress?: string } | undefined;
      if (answer.pending === true || answer.sources.length === 0) {
        ran = await job(game, first.scoped);
        answer = await resolve(game, first.scoped);
      }
      const blobRef = answer.sources[0]?.blobRef;
      return { bytes: blobRef === undefined ? null : toBytes(await memory.cache.open(blobRef)), answer, status: 302, ...(ran === undefined ? {} : { ran }) };
    },
  };
}
