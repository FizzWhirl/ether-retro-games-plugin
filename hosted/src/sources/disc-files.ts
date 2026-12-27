// Which files are a disc's: one rule, read by the merge, Hasheous's grouping and the whole-archive path.

/**
 * A disc's sheet, which names its image and tracks: a cue sheet, a CloneCD control file (TOSEC's
 * `X.ccd` beside `X.img` and `X.sub`) or a GD-ROM's GDI.
 */
export const SHEET = /\.(?:cue|ccd|gdi)$/i;

/** A disc's file: a sheet, an image, or a track. */
export const DISC_FILE = /\(Track \d+\)|\.(?:cue|ccd|gdi|iso|chd|cdi|img|mds)$/i;

/**
 * One track of a floppy's raw flux, a file a track and side (`disk1_00.0.raw` to `disk1_83.1.raw`): no
 * emulator the clients launch opens one. Read as games, 13,952 of them made 3,220 of Amiga's list and 168 of
 * Atari ST's (2026-12-24).
 */
export const FLUX_TRACK = /\d{2}\.[01]\.raw$/i;

/** A sheet's name without its extension: the stem its image and tracks share. */
export function sheetStem(sheet: string): string {
  return sheet.replace(SHEET, "");
}
