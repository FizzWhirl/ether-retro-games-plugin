// Whether the set index holds one game, by both of a plan's steps (`intake/publish.ts`, `askSources`).

import type { Host } from "../host.ts";
import { heldExactly, heldNamed, sourcedGame, type NamedSoFar } from "../intake/sourced.ts";
import type { StoredGame } from "../sources/store.ts";

export async function heldInIndex(host: Host, slug: string, game: StoredGame): Promise<boolean | null> {
  const asked = sourcedGame(game);
  if (asked === null) return null;
  let held = false;
  // One bucket a call, as a plan with no time left reads them.
  for (let at: number | null = 0; at !== null; ) {
    const exact: Awaited<ReturnType<typeof heldExactly<string>>> = await heldExactly(host, slug, new Map([["game", asked]]), at, () => true);
    if (exact === null) return null;
    held ||= exact.held.length > 0;
    at = exact.next;
  }
  if (held) return true;
  const found: NamedSoFar<string> = new Map();
  for (let at: number | null = 0; at !== null; ) {
    const named: Awaited<ReturnType<typeof heldNamed<string>>> = await heldNamed(host, slug, new Map([["game", asked]]), found, at, () => true);
    if (named === null) return null;
    at = named.next;
  }
  return found.get("game")?.held ?? false;
}
