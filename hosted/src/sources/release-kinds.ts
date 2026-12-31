// What kind of release a DAT record is, beyond a plain game: one rule for every provider.
//
// Every reader classifies a record before games are formed, and the owner chooses which kinds the
// catalogue lists (`LISTED_KINDS`, the options of the `listedKinds` setting). A kind left out is never one of a game's files,
// never 1G1R's pick and never a listing entry. The rules and the counts they were measured on are the
// DAT sources study (docs/audits/2026-12-09-dat-sources.md, "Junk rules"), with the owner's decisions:
// every kind is the owner's choice, cracks are left out by default, and fixes and translations listed,
// each as its own release.
//
// Always listed, and left to the clients' own filters and 1G1R: betas, prototypes, `(Unl)`,
// `(Aftermarket)`, homebrew, educational software and TOSEC `[a]` alternates.

import { latelyMany } from "../remembered.ts";

/** A kind of release other than a plain game. */
export type ReleaseKind =
  | "bad"
  | "overdump"
  | "hack"
  | "pirate"
  | "crack"
  | "trainer"
  | "modified"
  | "bios"
  | "program"
  | "demo"
  | "fix"
  | "translation";

/** One kind the owner chooses to list or not. */
export interface ListedKind {
  kind: ReleaseKind;
  title: string;
  description: string;
  /** Listed on a fresh install: no for what is not a working game, yes for fixes and translations. */
  listed: boolean;
}

/**
 * The kinds the owner may list, in the order the settings show them. BIOS files and programs are not
 * among them: they are never listed (owner, 2026-12-09), so `isListed` refuses them whatever is chosen.
 */
export const LISTED_KINDS: readonly ListedKind[] = [
  { kind: "bad", title: "Bad dumps", description: "Copies the dump groups mark as bad or incomplete ([b], [u]).", listed: false },
  { kind: "overdump", title: "Overdumps", description: "Copies with extra data past the end of the game ([o]).", listed: false },
  { kind: "hack", title: "Hacks", description: "Games someone changed: new levels, graphics or text ([h], (Hack)).", listed: false },
  { kind: "pirate", title: "Pirate copies", description: "Unlicensed copies of other games, multicarts and bootlegs ([p], (Pirate)).", listed: false },
  { kind: "crack", title: "Cracks", description: "Copies with the copy protection removed, mostly on home computers ([cr]).", listed: false },
  { kind: "trainer", title: "Trainers", description: "Copies with cheats added ([t]).", listed: false },
  { kind: "modified", title: "Modified copies", description: "Copies changed in other ways, or carrying a virus ([m], [v]).", listed: false },
  { kind: "demo", title: "Demos", description: "Demo discs, kiosk builds, samples, trials and scene demos.", listed: false },
  { kind: "fix", title: "Fixes", description: "Copies fixed to run on more systems or in another video standard ([f]).", listed: true },
  { kind: "translation", title: "Fan translations", description: "Games translated by fans, such as a Japan-only game in English ([T+Eng], [tr]).", listed: true },
];

/** What a Hasheous record says about itself beyond its name. */
export interface KindFacts {
  /** The record's signature source (`TOSEC`, `NoIntros`, …). */
  source?: string;
  /** TOSEC's flags, the keys of the record's own `Attributes` (`b`, `h`, `cr`, …). */
  flags?: readonly string[];
  /** TOSEC's `categories` (`Games`, `Applications`, `Demos`, …). */
  categories?: readonly string[];
  /** No-Intro's `file.bad`, or a `Status` of `baddump`/`nodump`. */
  bad?: boolean;
}

/**
 * A fan translation's tag: GoodTools' `[T+Eng…]` and `[T-Ger]`, En-ROMs' `[T-En by …]` (and the `(T-En by …`
 * two of its machines write), TOSEC's `[tr en]`. Case matters: a trainer is `[t…]`.
 */
const TRANSLATION_TAG = /\[T[+-][^\]]*\]|\[tr(?:\s[^\]]*)?\]|\(T-En\b/;

// First match wins, so a hacked translation (`[T+Eng][h]`) is a hack: the junk kinds come first.
const NAMED: ReadonlyArray<readonly [ReleaseKind, RegExp]> = [
  ["bad", /\[[bu]\d*(?:\s[^\]]*)?\]|\(bad dump\)/i],
  // MAME and FinalBurn Neo say a set is a hack anywhere in a tag: `(Hack, v1.4)`, `(Playable Boss,
  // Hack)`, `(Stage Select Hack)`, `(hack of Twinkle Star Sprites)`, `(Japan, no protection hack)`; so do
  // No-Intro-styled hacks (`(Font Hack)`). TOSEC's publishers `(Hack 'n' Trade)` and `(Hack & Slash Co)`
  // are not hacks.
  ["hack", /\[h\d*(?:\s[^\]]*)?\]|\[hack\]|\([^()]*\bhack\b(?!\s*(?:&|'?n'))[^()]*\)/i],
  ["crack", /\[cr(?:\s[^\]]*)?\]/i],
  // A bootleg is MAME's and FinalBurn Neo's word for an arcade pirate copy, in any tag of the title
  // (`(bootleg)`, `(Revision A, bootleg)`, `(Chinese bootleg)`, `(bootleg of Defender)`); a game named
  // so (`Bootleg Sampler (Europe)`) is not one, nor is TOSEC's publisher `(Bootleg Software)`.
  ["pirate", /\[p\d*(?:\s[^\]]*)?\]|\(pirate\)|[([][^()[\]]*\bbootleg\b(?!\s+software)[^()[\]]*[)\]]/i],
  ["overdump", /\[o\d*(?:\s[^\]]*)?\]/i],
  // Lower case only: `[T+Eng]` and `[T-Ger]` are translations. TOSEC writes a trainer `[t]` or
  // `[t +2 Group]`, GoodTools `[t1]`.
  ["trainer", /\[t\d*\]|\[t \+[^\]]*\]/],
  // TOSEC's `[v]` is a virus; `[v1]`, `[v1.0]` or `[v071113]` after a translation is its version, not that.
  ["modified", /\[m\d*(?:\s[^\]]*)?\]|\[v(?:\s[^\]]*)?\]/],
  ["bios", /^\[BIOS\]|\(BIOS\)/i],
  ["program", /\b(?:BIOS|Firmware)\s+(?:Updater|Update|Flasher)\b|\((?:Program|Test Program|Application|Utility|Tool|Test Cartridge|Diagnostics?|Enhancement Chip|Debug)\b[^)]*\)/i],
  ["demo", /\((?:Demo|Kiosk|Sample|Trial|Preview)\b[^)]*\)/i],
  ["translation", TRANSLATION_TAG],
  ["fix", /\[f\d*(?:\s[^\]]*)?\]|\[fixed[^\]]*\]/i],
];

/** TOSEC flags, by kind, in the same order. */
const FLAGS: ReadonlyArray<readonly [string, ReleaseKind]> = [
  ["b", "bad"],
  ["u", "bad"],
  ["h", "hack"],
  ["cr", "crack"],
  ["p", "pirate"],
  ["o", "overdump"],
  ["t", "trainer"],
  ["m", "modified"],
  ["v", "modified"],
  ["tr", "translation"],
  ["f", "fix"],
];

/** How bad a kind is: its place in {@link NAMED}, junk first. */
const SEVERITY: ReadonlyMap<ReleaseKind, number> = new Map(NAMED.map(([kind], index) => [kind, index]));

/** The worst kind a name says, {@link NAMED} being in that order. */
const kindInName = latelyMany((name: string): ReleaseKind | null => NAMED.find(([, pattern]) => pattern.test(name))?.[0] ?? null);

/** The TOSEC flags {@link FLAGS} reads, for a reader picking them out of a record's attributes. */
export const KIND_FLAGS: ReadonlySet<string> = new Set(FLAGS.map(([flag]) => flag));

const GAME_CATEGORIES = new Set(["Games", "Homebrew", "Educational"]);
const FIRMWARE = new Set(["Firmware", "Operating Systems"]);
const DEMOS = new Set(["Demos", "Cracktros", "Intros"]);

/**
 * The kind of release a record is, or null for a plain game.
 *
 * `names` are the record's file name and, for a DAT, its game name, either of which may carry the tag
 * (TOSEC names the file, No-Intro both).
 */
export function releaseKind(names: readonly string[], facts: KindFacts = {}): ReleaseKind | null {
  if (facts.bad === true) return "bad";
  // **Flags and name together, the worse kind winning.** A flag answered alone, so a TOSEC translation
  // whose name also says `[b4]` was listed as a translation: the library audit found 51 bad dumps,
  // hacks and pirate copies of translations stored on NES (2026-12-10).
  let found: ReleaseKind | null = null;
  if (facts.flags !== undefined && facts.flags.length > 0) {
    for (const [flag, kind] of FLAGS) {
      if (facts.flags.includes(flag)) {
        found = kind;
        break;
      }
    }
  }
  for (const name of names) {
    const kind = name === "" ? null : kindInName(name);
    if (kind !== null && (found === null || SEVERITY.get(kind)! < SEVERITY.get(found)!)) found = kind;
  }
  if (found !== null) return found;
  // TOSEC files everything a machine ran: a record it filed under other categories only is not a
  // game. **A record with no category is left to its name**: on the console dumps those are games
  // (Famicom Disk System: 329 of 991 TOSEC records, *Donkey Kong (1981)(Nintendo).fds* among them),
  // though on C64 most of its 23,891 are diskmags and music (DAT study, 2026-12-09).
  const categories = facts.categories;
  if (facts.source === "TOSEC" && categories !== undefined && categories.length > 0) {
    if (categories.some((category) => GAME_CATEGORIES.has(category))) return null;
    if (categories.some((category) => FIRMWARE.has(category))) return "bios";
    return categories.some((category) => DEMOS.has(category)) ? "demo" : "program";
  }
  return null;
}

/**
 * The kind of a record its source says is a fan translation (En-ROMs, ADR-0091): a translation unless
 * its name already says it is worse (a hack, a bad dump, …), as {@link releaseKind} ranks them.
 */
export function asTranslation(kind: ReleaseKind | null): ReleaseKind {
  return kind !== null && SEVERITY.get(kind)! < SEVERITY.get("translation")! ? kind : "translation";
}

/**
 * The title of the game a translation was made from: its own title cut at its first translation tag
 * ({@link TRANSLATION_TAG}), so the patch and version tags after it go too. `Tetris (Japan) [T-En by
 * Someone v1.0]` and `Tetris (Japan) [T+Eng1.0_Someone]` are both `Tetris (Japan)`. Null for a title with
 * no translation tag, or nothing before it.
 */
export function originalTitle(title: string): string | null {
  const at = title.search(TRANSLATION_TAG);
  const original = at < 0 ? "" : title.slice(0, at).trim();
  return original === "" ? null : original;
}

/**
 * Every kind the owner may list. An import keeps them all, each game marked with its kind, and the
 * owner's choice acts when a platform is published (ADR-0076): one catalogue serves every choice.
 */
export const EVERY_KIND: ReadonlySet<ReleaseKind> = new Set(LISTED_KINDS.map((entry) => entry.kind));

/** Whether an import keeps a record of this kind at all: BIOS files and programs are never games. */
export function isKept(kind: ReleaseKind | null | undefined): boolean {
  return kind !== "bios" && kind !== "program";
}

/** The kinds a fresh install lists. */
export const DEFAULT_LISTED: ReadonlySet<ReleaseKind> = new Set(LISTED_KINDS.filter((entry) => entry.listed).map((entry) => entry.kind));

/** Whether a record of this kind is listed: a plain game always is. */
export function isListed(kind: ReleaseKind | null | undefined, listed: ReadonlySet<ReleaseKind>): boolean {
  if (kind === null || kind === undefined) return true;
  return kind !== "bios" && kind !== "program" && listed.has(kind);
}

/** The listed kinds as one stable string, part of the publish's selection so a change republishes. */
export function listedFingerprint(listed: ReadonlySet<ReleaseKind>): string {
  return LISTED_KINDS.filter((entry) => listed.has(entry.kind))
    .map((entry) => entry.kind)
    .join(",");
}
