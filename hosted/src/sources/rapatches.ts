// RetroAchievements' patched games: hacks and translations RetroAchievements supports, each listed as
// a game of its own and made at play by patching its base ROM (ADR-0101).
//
// **Where they come from.** RetroAchievements links each supported hack or translation to a game by the
// patched file's MD5, and `API_GetGameHashes` names the patch that makes it (`PatchUrl`, a ZIP in the
// RAPatches repository on GitHub). The catalogue build reads those (`scripts/rapatches-scan.ts`, kept
// between builds), and the footer of each BPS or UPS patch says the base it was made for and the file
// it makes, by CRC-32 and size (`sources/patch.ts`). So a patch whose base is a game of the platform's
// catalogue is a game: its file is the footer's target, its name RetroAchievements' for that hash, its
// kind a hack or a translation by the RAPatches folder it sits in, behind the owner's switches for
// those kinds (ADR-0076). The build publishes, beside each platform's index, `<slug>.rapatches.json`:
// how to make each of those files (its base and its patch, pinned at the RAPatches commit read).
//
// **At play** (`intake/patched.ts`): the base is fetched as any game's file is, by its SHA-1; the
// patch from RAPatches at that commit; the patched file is checked against the footer's CRC-32 and
// size, and served as a verified file.
//
// **What is left out, and why.** Disc platforms (xdelta, and files the guest cannot hold), IPS (no
// checksums, so neither the base nor the result could be checked: NES's patches are IPS), a ZIP of
// several patches whose files cannot be told apart by name, a hash RetroAchievements marks `msu1` (it
// needs audio files beside the ROM), and the RAPatches folders other than hacks and translations
// (subsets, fixes, improvements, cosmetic changes). N64 waits: its hacks run to 64 MiB, which the guest
// would have to encode and hand to the cache in one piece.

import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { BlobStore } from "./blob.ts";
import { utf8Decode } from "./bytes.ts";
import type { DatRecord } from "./dat.ts";
import { prebuiltFile, prebuiltIndex } from "./prebuilt.ts";
import type { StoredGame } from "./store.ts";
import { extensionSuffix } from "./names.ts";

/** The RAPatches repository on GitHub. */
export const RAPATCHES_REPO = "RetroAchievements/RAPatches";

/**
 * The platforms whose RetroAchievements patches are listed, by the RAPatches folder holding them.
 * Cartridge platforms only; each patch's own footer then says whether it is BPS or UPS.
 */
export const RA_PATCH_PLATFORMS: Readonly<Record<string, string>> = {
  snes: "SNES",
  gba: "GBA",
  genesis: "MD",
  gb: "Game Boy",
  gbc: "GBC",
  sms: "Master System",
  gamegear: "Game Gear",
};

/** The RAPatches folders listed, by the kind of release their patches make. */
export const RA_PATCH_KINDS: Readonly<Record<string, "hack" | "translation">> = {
  Hacks: "hack",
  Hack: "hack",
  Translation: "translation",
};

/** One patch the build read: a member of a RAPatches ZIP, and the RetroAchievements hash it makes. */
export interface RaPatch {
  /** The ZIP's path in the repository, as RAPatches names it. */
  path: string;
  /** The patch's name in the ZIP. */
  member: string;
  kind: "hack" | "translation";
  /** RetroAchievements' game id the hash is linked to. */
  game: number;
  /** RetroAchievements' name of the patched file, its extension left out. */
  name: string;
  /** RetroAchievements' MD5 of the patched file. */
  md5: string;
  format: "bps" | "ups";
  sourceSize: number;
  sourceCrc32: string;
  targetSize: number;
  targetCrc32: string;
}

/** How to make one patched file, as `<slug>.rapatches.json` lists it. */
export interface RaPatchRecipe {
  /** The patched file: the catalogue's CRC-32 and size for it. */
  crc32: string;
  size: number;
  /** RetroAchievements' MD5 of the patched file. */
  md5: string;
  /** RetroAchievements' game id. */
  game: number;
  /** The base game's file, as the catalogue lists it, and its game's title. */
  base: { title: string; rom: string; sha1: string; crc32: string; size: number };
  path: string;
  member: string;
}

/** `<slug>.rapatches.json`: the RAPatches commit read, and every patched file the platform lists. */
export interface RaPatchFile {
  commit: string;
  patches: RaPatchRecipe[];
}

export function prebuiltRaPatchesName(slug: string): string {
  return `${slug}.rapatches.json`;
}

/** A RAPatches file at a commit, as GitHub serves it. */
export function raPatchUrl(commit: string, path: string): string {
  return `https://raw.githubusercontent.com/${RAPATCHES_REPO}/${commit}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** A patched file's key: its CRC-32 and size, which is all the catalogue knows of it before it is made. */
export function patchedKey(crc32: string, size: number): string {
  return `${crc32.toLowerCase()}:${size}`;
}

/**
 * The records the import adds for the platform's patches: each patch whose base is a plain game's file
 * with a SHA-1 among `records` (by the footer's CRC-32 and size), named as RetroAchievements names it,
 * with the base's extension, and of its folder's kind. One record a patched file: a second patch making
 * the same bytes adds nothing.
 */
export function raPatchRecords(patches: readonly RaPatch[], records: readonly DatRecord[]): DatRecord[] {
  const bases = new Map<string, DatRecord>();
  for (const record of records) {
    if (record.kind !== undefined || record.sha1 === "" || record.size === null || record.crc32 === "") continue;
    const key = patchedKey(record.crc32, record.size);
    if (!bases.has(key)) bases.set(key, record);
  }
  const out: DatRecord[] = [];
  const made = new Set<string>();
  for (const patch of patches) {
    const base = bases.get(patchedKey(patch.sourceCrc32, patch.sourceSize));
    const key = patchedKey(patch.targetCrc32, patch.targetSize);
    if (base === undefined || made.has(key) || bases.has(key)) continue;
    made.add(key);
    out.push({
      gameName: patch.name,
      romName: `${patch.name}${extensionSuffix(base.romName)}`,
      size: patch.targetSize,
      crc32: patch.targetCrc32.toLowerCase(),
      md5: patch.md5.toLowerCase(),
      sha1: "",
      status: "",
      acceptable: true,
      authority: "rapatches",
      kind: patch.kind,
    });
  }
  return out;
}

/**
 * How to make each patched file the platform's stored games list: the patch, and its base found among
 * the plain games by the footer's CRC-32 and size. What the build publishes as `<slug>.rapatches.json`.
 */
export function raPatchRecipes(patches: readonly RaPatch[], games: readonly StoredGame[]): RaPatchRecipe[] {
  const bases = new Map<string, RaPatchRecipe["base"]>();
  const patched = new Set<string>();
  for (const game of games) {
    for (const part of game.parts) {
      if (part.size === null || part.crc32 === "") continue;
      const key = patchedKey(part.crc32, part.size);
      if ((game.kind === "hack" || game.kind === "translation") && part.sha1 === "") patched.add(key);
      else if (game.kind === undefined && part.sha1 !== "" && !bases.has(key)) {
        bases.set(key, { title: game.title, rom: part.rom, sha1: part.sha1, crc32: part.crc32, size: part.size });
      }
    }
  }
  const out: RaPatchRecipe[] = [];
  const seen = new Set<string>();
  for (const patch of patches) {
    const key = patchedKey(patch.targetCrc32, patch.targetSize);
    const base = bases.get(patchedKey(patch.sourceCrc32, patch.sourceSize));
    if (base === undefined || !patched.has(key) || seen.has(key)) continue;
    seen.add(key);
    out.push({ crc32: patch.targetCrc32.toLowerCase(), size: patch.targetSize, md5: patch.md5.toLowerCase(), game: patch.game, base, path: patch.path, member: patch.member });
  }
  return out.sort((a, b) => a.path.localeCompare(b.path) || a.member.localeCompare(b.member));
}

/** The recipes of a `<slug>.rapatches.json`'s text, each checked for shape; any other entry is dropped. */
export function raPatchFile(text: string): RaPatchFile {
  const parsed = JSON.parse(text) as Partial<RaPatchFile> | null;
  const commit = typeof parsed?.commit === "string" && /^[0-9a-f]{40}$/.test(parsed.commit) ? parsed.commit : null;
  if (commit === null || !Array.isArray(parsed?.patches)) throw new Error("not a RetroAchievements patch list");
  const hex = (value: unknown, length: number): boolean => typeof value === "string" && value.length === length && /^[0-9a-f]+$/.test(value);
  const size = (value: unknown): boolean => typeof value === "number" && Number.isSafeInteger(value) && value > 0;
  const patches = parsed.patches.filter(
    (entry): entry is RaPatchRecipe =>
      typeof entry === "object" &&
      entry !== null &&
      hex(entry.crc32, 8) &&
      size(entry.size) &&
      typeof entry.path === "string" &&
      typeof entry.member === "string" &&
      typeof entry.base === "object" &&
      entry.base !== null &&
      hex(entry.base.sha1, 40) &&
      hex(entry.base.crc32, 8) &&
      size(entry.base.size) &&
      typeof entry.base.rom === "string" &&
      typeof entry.base.title === "string",
  );
  return { commit, patches };
}

/**
 * The platform's `<slug>.rapatches.json` from the built catalogue at `base`, checked by its hash; null
 * when the platform has none. Throws when the catalogue names one that cannot be had. Read by a job
 * making a patched file, once a call: the file is small, and the download is not kept.
 */
export async function prebuiltRaPatches(host: Host, base: string, format: number, slug: string): Promise<RaPatchFile | null> {
  if (RA_PATCH_PLATFORMS[slug] === undefined) return null;
  const entry = (await prebuiltIndex(host, base, format)).platforms[slug]?.rapatches;
  if (entry === undefined) return null;
  const ref = await prebuiltFile(host, base, prebuiltRaPatchesName(slug), entry, `rapatches-${slug}.json`);
  try {
    return raPatchFile(utf8Decode(await new BlobStore(host, LIBRARY_KEY).read(ref)));
  } finally {
    await Promise.resolve(host.cache.delete(ref)).catch(() => undefined);
  }
}
