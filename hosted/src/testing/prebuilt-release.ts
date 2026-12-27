// A built catalogue's files as its release holds them (`scripts/catalogue-release.sh`), for a memory host's network.
import { prebuiltIndexName, prebuiltMetaName, prebuiltZipName } from "../sources/prebuilt.ts";
import { zipBuild } from "./digest.ts";

/** Each file by its URL under `base`: a ZIP of itself, but for `catalogue.json` and the metas. */
export function asReleased(base: string, files: Record<string, Uint8Array>): Record<string, { bytes: Uint8Array }> {
  const plain = (name: string): boolean => name === prebuiltIndexName() || name.endsWith(prebuiltMetaName(""));
  return Object.fromEntries(
    Object.entries(files).map(([name, bytes]) => (plain(name) ? [base + name, { bytes }] : [base + prebuiltZipName(name), { bytes: zipBuild([{ name, data: bytes }]) }])),
  );
}
