// The ids games used to have (ADR-0112). A game's id is a hash of its title, so a title that changes, or a
// game folded into another, moves the id; a viewer's save, rating or collection was filed under the old
// one. The catalogue build finds which game now holds the same file and publishes the pairs in
// `catalogue.json` (`scripts/catalogue-former-ids.ts`); an install keeps them here, and what reads a
// record or a request by a game's id reads it through `currentIds`.
//
// Records are not rewritten: a device may go on sending an old id long after the catalogue moved, and a
// record filed under either is found under both.

import type { KvService } from "../host.ts";

/** A former id and the id that now holds its file. */
export type FormerId = readonly [former: number, current: number];

const LIST_KEY = "former-ids:v1:list";
/** Which build the list is from: read on every lookup, where the list is read once a build. */
const BUILD_KEY = "former-ids:v1:build";

export class CurrentIds {
  private readonly moved: ReadonlyMap<number, number>;
  private readonly formers = new Map<number, number[]>();

  constructor(pairs: readonly FormerId[]) {
    this.moved = new Map(pairs);
    for (const [former, current] of pairs) this.formers.set(current, [...(this.formers.get(current) ?? []), former]);
  }

  /** The id a game has now: `id` itself unless it moved. */
  of(id: number): number {
    return this.moved.get(id) ?? id;
  }

  /** Every id the game was or is filed under, its current one first. */
  all(id: number): number[] {
    const current = this.of(id);
    return [current, ...(this.formers.get(current) ?? [])];
  }
}

const NONE = new CurrentIds([]);
/** The last list read, by its build: the same for every call this instance answers. */
let held: { build: string; ids: CurrentIds } | null = null;

export async function currentIds(kv: KvService): Promise<CurrentIds> {
  const build = await kv.get(BUILD_KEY);
  if (!build) return NONE;
  if (held?.build === build) return held.ids;
  const raw = await kv.get(LIST_KEY);
  if (!raw) return NONE;
  try {
    held = { build, ids: new CurrentIds(pairsOf(JSON.parse(raw))) };
    return held.ids;
  } catch {
    return NONE;
  }
}

/** Keep the list a build published. One with no list (an older build) leaves what is held. */
export async function keepFormerIds(kv: KvService, build: string, published: unknown): Promise<void> {
  if (published === undefined || (await kv.get(BUILD_KEY)) === build) return;
  // The list before the build that names it: a crash between them reads the list again next time.
  await kv.put(LIST_KEY, JSON.stringify(pairsOf(published)));
  await kv.put(BUILD_KEY, build);
}

function pairsOf(value: unknown): FormerId[] {
  if (!Array.isArray(value)) return [];
  return value.filter((pair): pair is [number, number] => Array.isArray(pair) && pair.length === 2 && pair.every((id) => Number.isSafeInteger(id) && id > 0));
}
