// A one-file game as "does a source hold it" is asked of it (`sourced.ts`), in both editions.

import type { StoredGame } from "../sources/store.ts";

/** What a sourced question needs of a one-file game, as a plan keeps it: the game without its other fields. */
export type SourcedGame = Pick<StoredGame, "title" | "kind" | "setName" | "cloneOf"> & {
  parts: [Pick<StoredGame["parts"][number], "rom" | "size" | "crc32" | "sha1">];
};

/** A game as {@link SourcedGame}, or null for a set of several files, which is never asked about. */
export function sourcedGame(game: StoredGame): SourcedGame | null {
  const [part] = game.parts;
  if (part === undefined || game.parts.length !== 1) return null;
  return {
    title: game.title,
    ...(game.kind === undefined ? {} : { kind: game.kind }),
    ...(game.setName === undefined ? {} : { setName: game.setName }),
    ...(game.cloneOf === undefined ? {} : { cloneOf: game.cloneOf }),
    parts: [{ rom: part.rom, size: part.size, crc32: part.crc32, sha1: part.sha1 }],
  };
}
