// A multi-disc game as Argosy needs it: one entry per disc, linked as siblings (ADR-0062).
//
// Argosy has two models of a multi-disc game (`RomMLibrarySyncService.kt`, `GameLauncher.kt`):
//
// - one game whose folder lists a file per disc, where it downloads that one file per disc and never
//   unpacks it (`finalizeCompletedFile`, a game-file download), so a cue-and-track disc arrives as
//   its cue alone;
// - one entry per disc, the entries linked as siblings, where each disc is its own download, a ZIP of
//   several files is unpacked (`processDownloadedFile`), and the discs are joined into one game with a
//   playlist (`consolidateMultiDiscGroup`).
//
// A game listed as one ZIP of every disc (ADR-0058) is neither. It downloads and unpacks, but Argosy
// does not know it is multi-disc: it writes a playlist, renames the folder `<title>.m3u`, and then
// hands its built-in core disc 1's cue from inside that folder, which the core takes for a playlist
// and fails to open (measured on the owner's device, 2026-11-29: both test games ran a few seconds).
//
// So Argosy is shown the second model. The game's own id is disc 1; each later disc has an id derived
// from it, answered by the detail route only, since Argosy fetches a sibling by id and the list need
// not carry it. Each disc's download is that disc's own ZIP from a trusted set (ADR-0059). A game with
// a disc no trusted set holds keeps the one-ZIP listing: Ether cannot stream a ZIP of some of an
// item's parts, and the plugin cannot build one in the cache.
//
// **On PlayStation each disc may be its CHD** (ADR-0070, amended 2026-12-17): when a trusted Redump
// CHD set holds every numbered disc under its exact name, each disc is served as that CHD, whatever
// trusted ZIPs exist. A game with a disc no CHD set holds is planned as before.
//
// **Discs that are CHDs are listed as the first model** (ADR-0062, amended 2026-12-28): one game whose
// folder lists a file per disc, which is how RomM itself lists a multi-disc game. A CHD needs no
// unpacking, so what rules that model out for a ZIP does not apply, and the second fails: Argosy saves a
// bare disc in the platform's folder, then makes the game's folder there under disc 1's own file name.
//
// Grout is shown the one ZIP as before: it unpacks a multi-file game and would leave a one-file `.zip`
// packed. Where every disc is a trusted CHD, that ZIP is of the CHDs (`intake/chd-set.ts`).

import type { Game } from "../catalogue.ts";
import type { Host } from "../host.ts";
import { discChd } from "../intake/disc-chd.ts";
import { setArchive } from "../sources/platforms.ts";
import { itemParts } from "../sources/zip-layout.ts";
import { discPlanKeyOf, numberedDiscs, wholeState } from "../sources/whole-archive.ts";
import { fileSafe, withoutTags } from "./names.ts";

/** Disc ids sit above every game id: `disc * 2^32 + gameId`, exact in a JSON number. */
const DISC_BASE = 4294967296;

export function discRomId(gameId: number, disc: number): number {
  return disc <= 1 ? gameId : disc * DISC_BASE + gameId;
}

/** The game and disc an id names: disc 0 for a game's own id. */
export function splitRomId(id: number): { gameId: number; disc: number } {
  if (!Number.isSafeInteger(id) || id < DISC_BASE) return { gameId: id, disc: 0 };
  return { gameId: id % DISC_BASE, disc: Math.floor(id / DISC_BASE) };
}

/** Argosy's HTTP client is OkHttp with its default agent; Grout's is Go's. */
export function wantsDiscEntries(headers: Record<string, string> | undefined): boolean {
  const agent = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === "user-agent")?.[1] ?? "";
  return /okhttp|argosy/i.test(agent);
}

/**
 * A save or state as the client can fetch it. RomM's `download_path` starts with `/`. Argosy hands it to
 * Retrofit's `@Url`, which resolves that against the host and drops the `/romm` the plugin is mounted at,
 * so every state and every named save slot was a 404 there. Without the slash it resolves under the
 * server's address, and Argosy's own image links trim the slash anyway. Grout joins the two as text and
 * needs it.
 */
export function withClientPaths<T extends object>(headers: Record<string, string> | undefined, payload: T): T {
  if (!wantsDiscEntries(headers)) return payload;
  const out = { ...payload } as Record<string, unknown>;
  if (typeof out.download_path === "string") out.download_path = out.download_path.replace(/^\/+/, "");
  if (out.screenshot !== null && typeof out.screenshot === "object") out.screenshot = withClientPaths(headers, out.screenshot);
  return out as T;
}

export interface DiscEntry {
  disc: number;
  /** The disc's own name, its sheet's without the extension: `Game (USA) (Disc 2)`. */
  title: string;
  /** The files of the game that are this disc's. */
  roms: string[];
  /** The size of the trusted ZIP, or the CHD, served for it. */
  size: number;
  /** True when the disc is served as a CHD (ADR-0070), not a ZIP. */
  chd?: boolean;
  /**
   * The disc's CHD is the game's own file (En-ROMs, ADR-0091): its index among the item's published
   * parts, which Ether streams alone and the file's own resolve answers.
   */
  part?: number;
}

/** The one file a disc's entry lists and answers to: its CHD, or its ZIP. */
export function discFileName(entry: DiscEntry): string {
  return `${fileSafe(entry.title)}.${entry.chd === true ? "chd" : "zip"}`;
}

/**
 * The game's numbered discs, or null when it is not two or more from disc 1, each with a sheet
 * (`numberedDiscs`: a bonus disc and a second pressing are left out).
 */
export function discsOf(game: Game): Array<Omit<DiscEntry, "size">> | null {
  const discs = numberedDiscs(game.parts.map((part) => ({ rom: part.romName })));
  if (discs.length < 2 || discs[0]!.disc !== 1 || discs.some((entry) => entry.title === null)) return null;
  return discs.map((entry) => ({ disc: entry.disc, title: entry.title!, roms: entry.files.map((file) => file.rom) }));
}

/** Where a game's disc entries are remembered, so a library sync does not look each one up again. */
export function discPlanKey(game: Game): string {
  return discPlanKeyOf(game.platformSlug, game.id);
}

/** How long a game's disc entries are remembered. */
export const DISC_PLAN_MS = 6 * 60 * 60 * 1000;

interface StoredPlan {
  at: number;
  /** The game's files as the plan was made for them: a game whose files changed is planned again. */
  fingerprint: string;
  discs: DiscEntry[] | null;
}

/**
 * The game's discs when every one has a trusted ZIP to serve, otherwise null and the game stays one
 * ZIP. Remembered for {@link DISC_PLAN_MS}: the answer shapes the listing, so it must not flip
 * between a sync and the download that follows it.
 */
export async function discPlan(host: Host, game: Game, now: number = Date.now()): Promise<DiscEntry[] | null> {
  const discs = discsOf(game);
  if (discs === null) return null;
  const fingerprint = game.parts.map((part) => `${part.romName}/${part.size}`).join("|");
  try {
    const stored = JSON.parse((await host.kv.get(discPlanKey(game))) ?? "null") as StoredPlan | null;
    if (stored !== null && stored.fingerprint === fingerprint && now - stored.at < DISC_PLAN_MS) return stored.discs;
  } catch {
    // Planned again below.
  }
  const answer = ownDiscs(game, discs) ?? (await chdDiscs(host, game, discs)) ?? (await zipDiscs(host, game.platformSlug, discs));
  await host.kv.put(discPlanKey(game), JSON.stringify({ at: now, fingerprint, discs: answer } satisfies StoredPlan));
  return answer;
}

/**
 * Every disc as the game's own CHD of it (En-ROMs' discs, ADR-0091), or null unless each disc is one
 * CHD of a known size that the item publishes as a part of its own.
 */
export function ownDiscs(game: Game, discs: ReadonlyArray<Omit<DiscEntry, "size">>): DiscEntry[] | null {
  const archive = setArchive(game.platformSlug, game.title, game.setName);
  const published = itemParts(archive.name, game.parts.map((part) => ({ rom: part.romName, sha1: part.sha1, crc32: part.crc32, size: part.size })), archive.playlist).parts as Array<{ rom?: string }>;
  const planned: DiscEntry[] = [];
  for (const disc of discs) {
    const part = game.parts.find((each) => each.romName === disc.roms[0]);
    const index = published.findIndex((each) => each.rom === disc.roms[0]);
    if (disc.roms.length !== 1 || !/\.chd$/i.test(disc.roms[0]!) || part === undefined || !(part.size > 0) || index < 0) return null;
    planned.push({ ...disc, size: part.size, chd: true, part: index });
  }
  return planned;
}

/** Every disc as its CHD from a trusted Redump CHD set (`discChd`), or null when a disc has none. */
async function chdDiscs(host: Host, game: Game, discs: ReadonlyArray<Omit<DiscEntry, "size">>): Promise<DiscEntry[] | null> {
  const planned: DiscEntry[] = [];
  for (const disc of discs) {
    const files = game.parts.filter((part) => disc.roms.includes(part.romName)).map((part) => ({ rom: part.romName, sha1: part.sha1 }));
    const chd = await discChd(host, { platformSlug: game.platformSlug, title: disc.title, files }).catch(() => null);
    if (chd === null) return null;
    planned.push({ ...disc, size: chd.size, chd: true });
  }
  return planned;
}

/** Every disc as its trusted ZIP (ADR-0059), or null when a disc has none. */
async function zipDiscs(host: Host, platformSlug: string, discs: ReadonlyArray<Omit<DiscEntry, "size">>): Promise<DiscEntry[] | null> {
  const planned: DiscEntry[] = [];
  let all = true;
  for (const disc of discs) {
    const size = await discSize(host, platformSlug, disc).catch(() => null);
    if (size === null) {
      all = false;
      break;
    }
    planned.push({ ...disc, size });
  }
  return all ? planned : null;
}

async function discSize(host: Host, platformSlug: string, disc: Omit<DiscEntry, "size">): Promise<number | null> {
  const state = await wholeState(host, { platformSlug, setName: disc.title, title: disc.title, roms: disc.roms });
  return state.kind === "held" ? state.copy.size : state.kind === "candidate" ? state.candidate.size : null;
}

/**
 * A multi-disc game as Argosy is listed it: a folder of its CHDs, or its first disc linked to the others
 * where they are ZIPs.
 */
export function asDiscGame(payload: Record<string, unknown>, game: Game, discs: readonly DiscEntry[]): Record<string, unknown> {
  return discs.every((entry) => entry.chd === true) ? asDiscFolder(payload, game, discs) : asDisc(payload, game, discs, 1);
}

/**
 * RomM's own shape of a multi-disc game: a folder named for the game, holding a file per disc. Each file's
 * id is its disc's (`discRomId`), so disc 1's is the game's own, and `fileContent` answers it.
 */
function asDiscFolder(payload: Record<string, unknown>, game: Game, discs: readonly DiscEntry[]): Record<string, unknown> {
  const filePath = `roms/${game.platformSlug}/${game.fsName}`;
  const size = discs.reduce((sum, entry) => sum + entry.size, 0);
  return {
    ...payload,
    fs_name: game.fsName,
    fs_name_no_ext: game.fsName,
    fs_name_no_tags: withoutTags(game.fsName, false),
    fs_extension: "",
    fs_size_bytes: size,
    size,
    multi: true,
    has_multiple_files: true,
    has_simple_single_file: false,
    has_nested_single_file: false,
    files: discs.map((entry) => ({
      id: discRomId(game.id, entry.disc),
      rom_id: game.id,
      file_name: discFileName(entry),
      file_path: filePath,
      full_path: `${filePath}/${discFileName(entry)}`,
      file_size_bytes: entry.size,
      category: "game",
      crc_hash: null,
      md5_hash: null,
      sha1_hash: null,
      missing_from_fs: false,
    })),
  };
}

/**
 * A game's payload as one disc's entry: a one-file `.zip` (or `.chd`) named for the disc, tagged `Disc N`, with
 * the other discs as its siblings. Everything else (title, cover, metadata, the user's rating) is
 * the game's, so Argosy sees one game in every disc.
 */
export function asDisc(payload: Record<string, unknown>, game: Game, discs: readonly DiscEntry[], disc: number): Record<string, unknown> {
  const entry = discs.find((candidate) => candidate.disc === disc) ?? discs[0]!;
  const id = discRomId(game.id, entry.disc);
  const fileName = discFileName(entry);
  const siblings = discs
    .filter((other) => other.disc !== entry.disc)
    .map((other) => ({
      id: discRomId(game.id, other.disc),
      // **The entry's own name**: Argosy joins a sibling only when its name is the entry's
      // (`RomMRom.sameGameSiblings`), and the entry's is `nameOf`'s, not always the title.
      name: payload.name,
      fs_name_no_tags: withoutTags(fileSafe(other.title)),
      fs_name_no_ext: fileSafe(other.title),
      is_main_sibling: other.disc === 1,
    }));
  const filePath = `roms/${game.platformSlug}`;
  return {
    ...payload,
    id,
    fs_name: fileName,
    fs_name_no_ext: fileSafe(entry.title),
    fs_name_no_tags: withoutTags(fileSafe(entry.title)),
    fs_extension: entry.chd === true ? "chd" : "zip",
    tags: [...((payload.tags as string[] | undefined) ?? []).filter((tag) => !/^Disc \d+$/i.test(tag)), `Disc ${entry.disc}`],
    fs_size_bytes: entry.size,
    size: entry.size,
    multi: false,
    has_multiple_files: false,
    has_simple_single_file: true,
    has_nested_single_file: false,
    siblings,
    sibling_roms: siblings,
    files: [
      {
        id,
        rom_id: id,
        file_name: fileName,
        file_path: filePath,
        full_path: `${filePath}/${fileName}`,
        file_size_bytes: entry.size,
        crc_hash: null,
        md5_hash: null,
        sha1_hash: null,
        missing_from_fs: false,
      },
    ],
  };
}
