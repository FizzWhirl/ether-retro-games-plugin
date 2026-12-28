// Which Hasheous members describe each game, and so whose ids at IGDB, RetroAchievements and the rest it
// takes. A shared checksum alone does not say so: discs share whole tracks. 358 of the Dreamcast's 2,230
// games hold the same second track, and Hasheous itself files games together over one, so one member's ids
// went to 243 differently titled games and Argosy, which joins games by IGDB id, showed them as variants
// of one (seen 2026-12-28).
import type { StoredGame } from "../src/sources/store.ts";
import { squashedTitle } from "../src/sources/titles.ts";

/** A Hasheous member with ids: its name, its ids by source, and the SHA-1s of the files it holds. */
export interface IdMember {
  name: string;
  ids: Record<string, string>;
  sha1s: ReadonlySet<string>;
}

/**
 * How many differently titled games a member may hold and still speak for one it does not name. A game's
 * regional names are two or three; the members above it are ones Hasheous joined over a shared track
 * (`Deep Fighter` holds 159 Dreamcast games). Of 2, 3, 4, 6 and 10, measured on the Dreamcast, 4 keeps
 * the regional names and leaves the joined ones out.
 */
const TITLES_IN_ONE_MEMBER = 4;

/** The same for a game some member does name: enough for its other regional name, and two games joined are not both let in. */
const TITLES_WHERE_NAMED = 2;

/** The letters that tell two titles apart when a member's titles are counted: `Tomb Raider II` and `III` are one. */
const TITLE_START = 8;

/** Whether one title is the other, or the other with a subtitle; under four letters only the same title counts. */
function sameTitle(a: string, b: string): boolean {
  if (a === b) return a !== "";
  const [short, long] = a.length < b.length ? [a, b] : [b, a];
  return short.length >= 4 && long.startsWith(short);
}

/**
 * Each game's ids, by game id, from `members` in the dump's order. A member describes a game when it holds
 * the game's largest file, which on a disc is its own data track or a long audio one, never the short
 * tracks discs share; a cartridge's one file is its largest. Of those members:
 *
 * - the ones titled as the game is come first;
 * - then those that hold few titles, whatever their name (`Biohazard` is in the member called `Resident
 *   Evil`): {@link TITLES_WHERE_NAMED} when a member names the game, else {@link TITLES_IN_ONE_MEMBER}.
 *
 * Of either, the one holding most of the game's bytes goes first, and each next one fills only what is lacking.
 */
export function idsByGame(stored: readonly StoredGame[], members: readonly IdMember[]): Map<number, Record<string, string>> {
  const bySha1 = new Map<string, number[]>();
  members.forEach((member, at) => {
    for (const sha1 of member.sha1s) bySha1.set(sha1, [...(bySha1.get(sha1) ?? []), at]);
  });

  const named = members.map((member) => squashedTitle(member.name));
  const titles = new Map<number, Set<string>>();
  const found: Array<{ game: StoredGame; title: string; holders: number[]; bytes: Map<number, number> }> = [];
  for (const game of stored) {
    const largest = Math.max(...game.parts.map((part) => part.size ?? 0));
    const bytes = new Map<number, number>();
    const holders = new Set<number>();
    for (const part of game.parts) {
      const size = part.size ?? 0;
      const holding = new Set([part.sha1, ...(part.altSha1 ?? [])].flatMap((sha1) => bySha1.get(sha1.toLowerCase()) ?? []));
      for (const at of holding) {
        bytes.set(at, (bytes.get(at) ?? 0) + size);
        if (size === largest) holders.add(at);
      }
    }
    if (holders.size === 0) continue;
    const title = squashedTitle(game.title);
    found.push({ game, title, holders: [...holders], bytes });
    // A hack is titled as its maker pleased and sits in its original's member.
    if (game.kind !== undefined) continue;
    for (const at of holders) titles.set(at, (titles.get(at) ?? new Set()).add(title.slice(0, TITLE_START)));
  }

  const out = new Map<number, Record<string, string>>();
  for (const { game, title, holders, bytes } of found) {
    const same = holders.filter((at) => sameTitle(title, named[at]!));
    const most = same.length > 0 ? TITLES_WHERE_NAMED : TITLES_IN_ONE_MEMBER;
    const others = holders.filter((at) => !same.includes(at) && (titles.get(at)?.size ?? 0) <= most);
    const mostBytes = (a: number, b: number) => bytes.get(b)! - bytes.get(a)! || a - b;
    const chosen = [...same.sort(mostBytes), ...others.sort(mostBytes)];
    if (chosen.length === 0) continue;
    const ids: Record<string, string> = {};
    for (const at of chosen) for (const [source, id] of Object.entries(members[at]!.ids)) ids[source] ??= id;
    out.set(game.id, ids);
  }
  return out;
}
