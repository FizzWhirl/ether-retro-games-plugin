// A game's LaunchBox images in the fields RomM clients read (ADR-0035 addendum 2026-11-23).
//
// Two clients, two readers, and one field where they disagree:
//
// * **Argosy** (v3.0.0-beta.10, `RomMModels.kt`, `RomMApiClient.kt`) takes screenshots, backgrounds,
//   clear logos and 3D boxes from `launchbox_metadata.images[]` by `type`, the 3D box also from
//   `launchbox_metadata.box3d_path`, and the box back and spine **only** from
//   `ss_metadata.box2d_back_path` / `box2d_side_path`. Every one goes through `buildResourceUrl` or
//   is used as is, and both accept an absolute `http…` URL.
// * **Grout** (v5.4.1.0, `romm/roms.go`, `screenscrapper.go`) joins every `ss_metadata.*_path` and
//   every `merged_screenshots` entry onto the server's address (`resolveAssetURL`,
//   `joinPathWithQuery`), so an absolute URL there becomes `<host>/assets/romm/resources/https:/…`.
//   It reads the `*_url` twins as they are, but only when the path is empty. It reads
//   `merged_screenshots` **before** `ss_metadata.screenshot_url`.
//
// So the absolute URLs go where Grout reads URLs (`screenshot_url`, `logo_url`, `fanart_url`,
// `box2d_back_url`, `box3d_url`) and where only Argosy reads (`launchbox_metadata`,
// `box2d_side_path`, which Grout has no field for). `merged_screenshots`, `fanart_path`,
// `logo_path` and `box3d_path` are not sent: Grout would join them, and Argosy has the same images
// from `launchbox_metadata`. The exception is `box2d_back_path`: Argosy has no other source for a box
// back, so it is sent, and Grout's optional box-back download then asks this server for a path it
// does not serve and gets a 404 instead of the image `box2d_back_url` alone would have given it.

// IGDB's screenshots and artwork for an opened game (`sources/igdb.ts`) go to the same fields, after
// LaunchBox's: Argosy's gallery lists both, and Grout's one screenshot and one fanart stay LaunchBox's
// where it has them. The trailer is `youtube_video_id`, set by `payload.ts`.

import { imageUrl as igdbImageUrl, type IgdbExtras } from "../sources/igdb.ts";
import { imageUrl, type GameMedia, type MediaCode } from "../sources/launchbox.ts";

/** IGDB's sizes: 1280×720 for a screenshot, 1920×1080 for artwork a client shows as a background. */
const IGDB_SCREENSHOT_SIZE = "720p";
const IGDB_ARTWORK_SIZE = "1080p";

/** LaunchBox's own type name for each kind, which Argosy filters `launchbox_metadata.images` by. */
const TYPE_OF: Readonly<Record<MediaCode, string>> = {
  c: "Box - Front",
  s: "Screenshot - Gameplay",
  f: "Fanart - Background",
  b: "Box - Back",
  p: "Box - Spine",
  d: "Box - 3D",
  l: "Clear Logo",
};

const ORDER: readonly MediaCode[] = ["c", "s", "f", "b", "p", "d", "l"];

/** LaunchBox's box front, the cover of a game libretro has none for (`scripts/launchbox-xml.ts` `MEDIA_TYPES`). */
export function boxFrontUrl(media: GameMedia | undefined): string | undefined {
  const front = media?.c;
  return front === undefined ? undefined : imageUrl(front.file);
}

/** `ss_metadata` and `launchbox_metadata` for a game with images; empty for one without. */
export function mediaFields(
  media: GameMedia | undefined,
  igdb?: IgdbExtras,
): { ss_metadata?: Record<string, string>; launchbox_metadata?: Record<string, unknown> } {
  const shots = (igdb?.screenshots ?? []).map((id) => igdbImageUrl(IGDB_SCREENSHOT_SIZE, id));
  const artworks = (igdb?.artworks ?? []).map((id) => igdbImageUrl(IGDB_ARTWORK_SIZE, id));
  const url = (code: MediaCode): string | undefined => (media?.[code] === undefined ? undefined : imageUrl(media[code]!.file));
  const ss: Record<string, string> = {};
  const set = (key: string, value: string | undefined): void => {
    if (value !== undefined) ss[key] = value;
  };
  set("screenshot_url", url("s") ?? shots[0]);
  set("logo_url", url("l"));
  set("fanart_url", url("f") ?? artworks[0]);
  set("box2d_back_path", url("b"));
  set("box2d_back_url", url("b"));
  set("box2d_side_path", url("p"));
  set("box2d_side_url", url("p"));
  set("box3d_url", url("d"));
  const images: Array<{ url: string; type: string; region?: string }> = [];
  for (const code of ORDER) {
    const image = media?.[code];
    if (image === undefined) continue;
    images.push({ url: imageUrl(image.file), type: TYPE_OF[code], ...(image.region === "" ? {} : { region: image.region }) });
  }
  for (const shot of shots) images.push({ url: shot, type: TYPE_OF.s });
  for (const artwork of artworks) images.push({ url: artwork, type: TYPE_OF.f });
  if (images.length === 0) return {};
  const box3d = url("d");
  return { ss_metadata: ss, launchbox_metadata: { images, ...(box3d === undefined ? {} : { box3d_path: box3d }) } };
}
