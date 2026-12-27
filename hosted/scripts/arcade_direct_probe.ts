// How many arcade games have a direct (archive.org, no debrid) copy, by the plugin's own set index and
// digest lookup, against the real archive.org (ADR-0099).
//
//   node scripts/arcade_direct_probe.ts <fbneo-dat> [mame-neogeo-xml]
//
// Builds the arcade catalogue's records as the import does (`itemSetRecord`, with the alternates), then
// an index of the arcade sets that hold `<short name>.zip` files (`publish`, `loosesOf`) and asks each
// game's SHA-1s in the order a play does (`lookupDigest`, catalogue's first). Reports games with a copy
// anyone may download, and with one only a signed-in account may. With MAME's Neo Geo list, also how many
// of its sets the index names a `<short name>.zip` of, which is what the arcade catalogue had before.
import { readFileSync } from "node:fs";

import { parseMetadata } from "../src/providers/archiveorg.ts";
import { CollectionIndexer, archivesOf, loosesOf, type SetPart } from "../src/providers/collections.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { alternateZips, itemSetRecord, readSetTitles } from "../src/sources/item-files.ts";
import { isRestrictedMetadata } from "../src/sources/restricted.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import type { DatRecord } from "../src/sources/dat.ts";

const ITEMS = ["fbnarcade-fullnonmerged", "arcade_arquivista.exe", "mame-merged", "hbmame_0244_roms"];
const [datPath, neogeoPath] = process.argv.slice(2);
if (datPath === undefined) {
  console.error("usage: node scripts/arcade_direct_probe.ts <fbneo-dat> [mame-neogeo-xml]");
  process.exit(2);
}

const host = new MemoryHost();
const blobs = new BlobStore(host, LIBRARY_KEY);
const indexer = new CollectionIndexer(host.kv, { blobs });
const restricted = new Set<string>();
const parts: SetPart[] = [];
const listings = new Map<string, ReturnType<typeof parseMetadata>>();
for (const identifier of ITEMS) {
  const body: unknown = await (await fetch(`https://archive.org/metadata/${identifier}`)).json();
  if (isRestrictedMetadata(body)) restricted.add(identifier);
  const files = parseMetadata(body);
  listings.set(identifier, files);
  const { archives, skipped } = archivesOf(files);
  const published = String((body as { metadata?: { publicdate?: string } }).metadata?.publicdate ?? "").slice(0, 10);
  // r-Roms sets are undated in the index (`setDate` reads the search's date), so the item named by r-Roms is.
  parts.push({ identifier, published: identifier === "fbnarcade-fullnonmerged" ? "" : published, archives, skipped, loose: loosesOf(files, "arcade") });
}
await indexer.publish("arcade", parts, { builtAt: new Date().toISOString() });

const titles = await readSetTitles(readFileSync(datPath, "utf8"));
const asRecord = (file: { name: string; size: number | null; sha1: string }): DatRecord => ({ gameName: file.name, romName: file.name, size: file.size, crc32: "", md5: "", sha1: file.sha1, status: "", acceptable: true });
const alternates = alternateZips(listings.get("arcade_arquivista.exe")!.map(asRecord), "");
const games = listings
  .get("fbnarcade-fullnonmerged")!
  .map((file) => itemSetRecord(asRecord(file), "arcade/", titles, alternates))
  .filter((record): record is DatRecord => record !== null);

let open = 0;
let account = 0;
let withAlternate = 0;
const byItem = new Map<string, number>();
const openSets = new Set<string>();
for (const game of games) {
  if (game.altSha1 !== undefined) withAlternate += 1;
  let best: string | null = null;
  for (const sha1 of [game.sha1, ...(game.altSha1 ?? [])]) {
    const entry = await indexer.lookupDigest("arcade", sha1, blobs);
    if (entry === null) continue;
    if (!restricted.has(entry.identifier)) {
      best = entry.identifier;
      break;
    }
    best ??= entry.identifier;
  }
  if (best === null) continue;
  byItem.set(best, (byItem.get(best) ?? 0) + 1);
  if (restricted.has(best)) account += 1;
  else {
    open += 1;
    openSets.add(game.setName ?? "");
  }
}
console.log(`restricted items: ${[...restricted].join(", ")}`);
console.log(`branch: ${games.length} games, ${withAlternate} with an alternate; a copy anyone may download ${open}, only with an account ${account}, none ${games.length - open - account}`);
console.log(`  first copy by item: ${JSON.stringify(Object.fromEntries(byItem))}`);

if (neogeoPath !== undefined) {
  const sets = [...readFileSync(neogeoPath, "utf8").matchAll(/<software name="([^"]+)"/g)].map((match) => match[1]!);
  const index = await indexer.load("arcade");
  const named = (set: string, publicOnly: boolean): boolean =>
    (index?.archives ?? []).some((archive) => archive.name.split("/").pop()!.toLowerCase() === `${set}.zip` && (!publicOnly || !restricted.has(archive.identifier)));
  const before = sets.filter((set) => named(set, true));
  console.log(`main (MAME's Neo Geo list): ${sets.length} sets; a <short name>.zip anyone may download ${before.length}, any ${sets.filter((set) => named(set, false)).length}`);
  const kept = before.filter((set) => openSets.has(set));
  const inCatalogue = before.filter((set) => games.some((game) => game.setName === set));
  console.log(`  of those ${before.length}, in the branch catalogue ${inCatalogue.length}, and with a copy anyone may download there ${kept.length}`);
  for (const set of ["mslug", "kof98", "bstars", "samsho", "garou"]) {
    const game = games.find((candidate) => candidate.setName === set);
    const entries = [];
    for (const sha1 of [game?.sha1 ?? "", ...(game?.altSha1 ?? [])]) {
      const entry = await indexer.lookupDigest("arcade", sha1, blobs);
      if (entry !== null) entries.push(`${entry.identifier}/${entry.name}`);
    }
    console.log(`  ${set}: ${entries.join(", ") || "none"}`);
  }
}
