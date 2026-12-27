// One-off parity probe: the TypeScript Hasheous converter against the Python one.
//
// Not a unit test, because it needs a real dump on disk. Run it after touching
// either converter:
//
//     curl -sL -o .scratch/probe/arduboy.zip \
//       https://hasheous.org/api/v1/Dumps/platforms/Arduboy.zip
//     node hosted/scripts/hasheous_parity.ts .scratch/probe/arduboy.zip

import { readFile } from "node:fs/promises";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { dumpRecords, signaturesIn, bestSource, sourcesIn, type RomSignature } from "../src/sources/hasheous.ts";
import { LIBRARY_KEY } from "../src/library.ts";

async function main(): Promise<number> {
  const path = process.argv[2];
  if (!path) {
    console.error("usage: node hosted/scripts/hasheous_parity.ts <dump.zip>");
    return 2;
  }
  const bytes = new Uint8Array(await readFile(path));
  const url = "https://probe.test/dump.zip";
  const host = new MemoryHost({ network: { [url]: { bytes } } });
  const blobs = new BlobStore(host, LIBRARY_KEY);
  const archive = await blobs.archive(url, "dump.zip");

  const signatures: RomSignature[] = [];
  for (const member of archive.members) {
    if (!member.name.toLowerCase().endsWith(".json")) continue;
    const data = await archive.bytes(member);
    signatures.push(...signaturesIn(JSON.parse(new TextDecoder().decode(data))));
  }

  const records = dumpRecords(signatures);
  const sources = [...sourcesIn(signatures)];
  const games = new Set(records.map((record) => record.gameName));
  const sha1s = records.filter((record) => record.sha1).map((record) => record.sha1).sort();

  console.log(
    JSON.stringify({
      members: archive.members.length,
      signatures: signatures.length,
      sources: Object.fromEntries(sources),
      source: bestSource(signatures),
      records: records.length,
      games: games.size,
      withSha1: sha1s.length,
      sha1Digest: sha1s.join("").length,
      firstSha1: sha1s[0] ?? "",
      lastSha1: sha1s[sha1s.length - 1] ?? "",
      sample: records.slice(0, 3).map((record) => [record.gameName, record.romName, record.size, record.crc32]),
    }),
  );
  return 0;
}

process.exitCode = await main();
