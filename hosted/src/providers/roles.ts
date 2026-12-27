// The three roles a source can play, as types (ADR-0014).
//
//   SetFinder  answers "which sets exist for this platform" — Internet Archive search, the r-Roms
//              index (`sources/rroms.ts`). It names sets; it does not list their files.
//   Expander   turns a set into the files it holds — Internet Archive (item metadata and published
//              digests), Minerva (its listing, one torrent per set).
//   Provider   delivers bytes for one file — Internet Archive and NoPayStation over HTTP, which this
//              plugin hashes and checks against the DAT; Minerva through Ether's debrid as a
//              `release`, which it never holds and so cannot check.
//
// A source can play more than one role: Internet Archive plays all three, NoPayStation finds and
// delivers from one catalogue, Minerva expands and (through debrid) delivers, r-Roms only finds.
// Verification is never a role: it stays in the core (`sources/verify.ts`), so no source vouches
// for its own bytes.

/** Where a set lives: whose expander can list it, and whose provider can deliver from it. */
export type SetHost = "archive_org" | "minerva";

/** One set a finder names. */
export interface FoundSet {
  host: SetHost;
  /** An archive.org identifier, or a minerva `Library/Set Name/` path. */
  id: string;
  /** The name the finder gives it, for a reason string or a log. */
  label: string;
  /** The one folder of an item of several systems that is this platform's (`Saturn/`); absent for the whole item. */
  folder?: string;
}

/** A source that answers which sets exist for a platform, from what it already holds. */
export interface SetFinder {
  readonly key: string;
  readonly label: string;
  /** The sets named for a platform, optionally only those on one host. No network: a job builds the finder's index. */
  setsFor(platformSlug: string, host?: SetHost): Promise<readonly FoundSet[]>;
}

/** A set's files, only its own folder's when it names one (`FoundSet.folder`). */
export function inFolder<T extends { name: string }>(files: readonly T[], folder: string | undefined): readonly T[] {
  return folder === undefined ? files : files.filter((file) => file.name.startsWith(folder));
}
