// The scope a stream ticket carries in its `source`, so Ether's resolve of it answers one copy of the
// game and nothing else (ADR-0042, ADR-0059, ADR-0062, ADR-0070). Ether passes the string back to the
// resolve and its job verbatim, and opens only the source whose id is the ticket's.
//
// The RomM routes mint these (`scopeSource`) and the resolve route and its job read them (`readScope`):
// one module for both ends, so a scope cannot be written one way and read another. The strings are
// what Ether stores in a ticket and must not change shape without a migration once v1 ships.

/** A set's own trusted archive, whole (ADR-0059); `archive:<disc>` for one disc of a game (ADR-0062). */
export const WHOLE_SOURCE = "archive";

/**
 * A one-file game's listed archive, whole (ADR-0070, `intake/listed-copy.ts`); `quicker:<size>` as the RomM
 * routes mint it, so a copy of another size chosen while the download waits is not served in its place.
 */
export const QUICKER_SOURCE = "quicker";

/**
 * A disc game's listed CHD from a trusted Redump CHD set, whole (ADR-0070, amended 2026-12-17;
 * `intake/disc-chd.ts`); `chd:<disc>` for one disc of a multi-disc game's Argosy entries (ADR-0062).
 */
export const CHD_SOURCE = "chd";

/** A game's N-th update or DLC, a file of a Minerva set's torrent (ADR-0042). */
const EXTRA_PREFIX = "extra:";

/** What a ticket names. `game` is an unscoped request: Ether's own player, or a game's one ticket. */
export type TicketScope =
  | { kind: "game" }
  | { kind: "quicker"; size: number | null }
  | { kind: "chd"; disc: number | null }
  | { kind: "whole"; disc: number | null }
  /** `at` is null when the string names no extra this plugin minted; the resolve refuses it with the reason. */
  | { kind: "extra"; at: number | null };

/** The `source` a ticket carries for a scope. */
export function scopeSource(scope: Exclude<TicketScope, { kind: "game" }>): string {
  switch (scope.kind) {
    case "quicker":
      return scope.size === null ? QUICKER_SOURCE : `${QUICKER_SOURCE}:${scope.size}`;
    case "chd":
      return scope.disc === null ? CHD_SOURCE : `${CHD_SOURCE}:${scope.disc}`;
    case "whole":
      return scope.disc === null ? WHOLE_SOURCE : `${WHOLE_SOURCE}:${scope.disc}`;
    case "extra":
      return `${EXTRA_PREFIX}${scope.at ?? ""}`;
  }
}

/** The scope a request's `source` names; anything this plugin did not mint is the unscoped game. */
export function readScope(source: unknown): TicketScope {
  if (typeof source !== "string") return { kind: "game" };
  if (source === QUICKER_SOURCE) return { kind: "quicker", size: null };
  const size = /^quicker:(\d+)$/.exec(source);
  if (size !== null) return { kind: "quicker", size: Number(size[1]) };
  if (source === CHD_SOURCE) return { kind: "chd", disc: null };
  const chdDisc = /^chd:(\d+)$/.exec(source);
  if (chdDisc !== null) return { kind: "chd", disc: Number(chdDisc[1]) };
  if (source === WHOLE_SOURCE) return { kind: "whole", disc: null };
  const disc = /^archive:(\d+)$/.exec(source);
  if (disc !== null) return { kind: "whole", disc: Number(disc[1]) };
  if (source.startsWith(EXTRA_PREFIX)) {
    const at = /^\d+$/.test(source.slice(EXTRA_PREFIX.length)) ? Number(source.slice(EXTRA_PREFIX.length)) : null;
    return { kind: "extra", at };
  }
  return { kind: "game" };
}
