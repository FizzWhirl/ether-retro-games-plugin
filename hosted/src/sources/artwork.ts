// Box art from libretro-thumbnails, as an install serves it.
//
// A directory of PNGs per platform whose filenames are the No-Intro names of the games. The catalogue
// build matches each game to one (`scripts/box-art.ts`) and writes the file name into the platform's
// metadata file (`GameMetadata.art`, ADR-0081); an install makes the URL from it ({@link coverUrlOf}).
//
// RomM reads this source the same way and stores the **URL** rather than downloading the
// bytes. That is what this module does too: the client loads the image itself, the plugin
// caches no artwork, and an install never fetches a listing.
//
// ## Where the files come from (ADR-0029)
//
// The images are the `libretro-thumbnails` GitHub organisation's repositories, one per system.
// `thumbnails.libretro.com` served the same files as an Apache autoindex until, measured
// 2026-11-21, its root index came back empty and every image path answered 404 — and Argosy
// rejected 190 covers as "no decodable image". So:
//
// * **Images** are `raw.githubusercontent.com/libretro-thumbnails/<repo>/HEAD/Named_Boxarts/<file>`.
//   `HEAD` is the default branch, which is `master` for most repositories and `main` for five
//   (Arduboy, Atari 8-bit Family, NEC PC-88, Philips CD-i, Sharp X1), so one spelling serves all.
//   Clients fetch these themselves; the plugin never does.
// * **The listing** is one GitHub API call per platform, `GET /repos/libretro-thumbnails/<repo>/
//   git/trees/HEAD:Named_Boxarts`: a tree-ish of `<ref>:<path>` names the subdirectory directly,
//   so there is no root-tree call first. Measured: NES, the largest, is 13,896 entries and
//   4.27 MB of JSON, `truncated: false`. The build asks for it, never an install.

import { resolvePlatform } from "./platforms.ts";
import type { GameMetadata } from "./catalogue-metadata.ts";

/** Where clients fetch the images: GitHub's raw file host. */
export const ART_ROOT = "https://raw.githubusercontent.com/libretro-thumbnails";
/** The default branch, whatever each repository calls it. */
export const ART_REF = "HEAD";

/**
 * Which image source the URLs on published items were built for.
 *
 * Recorded with each platform's publish (`Published.art`), so changing the source — as moving from
 * `thumbnails.libretro.com` to GitHub did — makes maintenance republish every platform, and the
 * per-item hash then writes exactly the items whose URL moved (ADR-0027). Change it whenever
 * `artUrl` changes, and whenever the build's matcher (`scripts/box-art.ts`) finds covers it did not
 * (`match:v2`: the stripped-tags tier; `match:v3`: English articles folded in it), so games already
 * published get them.
 */
export const ART_SOURCE = "github-raw:HEAD:v1;match:v3";

/**
 * The libretro directory for a platform, or null when it publishes none.
 *
 * From the generated platform table, which spells systems the way the authorities do
 * (`Nintendo - Game Boy`) rather than the way a viewer reads them (`Game Boy`).
 */
export function systemFor(platformSlug: string): string | null {
  const name = resolvePlatform(platformSlug)?.libretroName ?? "";
  return name === "" ? null : name;
}

/**
 * Repositories whose name is not the system name with spaces turned into underscores.
 *
 * Checked 2026-11-21 for every distinct `libretroName` in `platforms.ts` (75) against the
 * organisation's repository list: these two were renamed. GitHub's API redirects the old names,
 * but a redirect is a second rate-limited call and raw file URLs are not promised to follow one,
 * so the current name is used. No system name holds `&`, `'` or `+`; the only other punctuation
 * in the organisation's repository names is `.` (`Tiger_-_Game.com`, `VTech_-_V.Smile`), kept.
 */
export const REPO_EXCEPTIONS: Readonly<Record<string, string>> = {
  "Atari - 8-bit": "Atari_-_8-bit_Family",
  "NEC - PC-8001 - PC-8801": "NEC_-_PC-88",
};

/** The `libretro-thumbnails` repository holding one system's images. */
export function repoFor(system: string): string {
  return REPO_EXCEPTIONS[system] ?? system.replace(/ /g, "_");
}

/**
 * Percent-encoding that matches Python's `urllib.parse.quote`.
 *
 * `encodeURIComponent` leaves `!*'()` literal while Python encodes them. Both spellings resolve on
 * GitHub's raw host — checked 2026-11-21 against real files holding `#`, `%`, `&`, `'`, `+`, `~`,
 * `;`, `!`, `$`, `=`, `@`, `,`, brackets and non-ASCII — so this keeps the one spelling the plugin
 * has always served. A space must be `%20`: a `+` in a path is a literal plus, and answers 404.
 */
function quoteLikePython(value: string): string {
  // A literal replacement each rather than a callback per character: nearly every name has a
  // parenthesis, and calling back into a function is the costly part of a `replace` in the guest.
  return encodeURIComponent(value)
    .replace(/!/g, "%21")
    .replace(/\*/g, "%2A")
    .replace(/'/g, "%27")
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29");
}

/** The URL a client fetches. The image itself is never proxied or stored. */
export function artUrl(system: string, filename: string): string {
  return `${ART_ROOT}/${repoFor(system)}/${ART_REF}/Named_Boxarts/${quoteLikePython(filename)}`;
}

/** A game's cover URL from what the build wrote for it (`GameMetadata.art`); undefined when it has none. */
export function coverUrlOf(platformSlug: string, metadata: GameMetadata | undefined): string | undefined {
  const system = metadata?.art === undefined ? null : systemFor(platformSlug);
  return system === null ? undefined : artUrl(system, metadata!.art!);
}
