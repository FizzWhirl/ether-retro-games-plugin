// Tier-1 coverage on well-known titles, which is the ceiling a user would notice.
//
// The offset-sampled measurement deliberately lands on obscure entries, where the
// interesting question is whether archive.org holds *our exact dump* at all. This one
// asks the complementary question: for the games people actually play, does tier 1
// work? Both numbers matter — one says whether the feature is viable, the other says
// whether the catalogue is.
//
//     node hosted/scripts/digest_coverage_known.ts

import { MemoryHost } from "../src/testing/memory-host.ts";
import { crc32, md5, sha1 } from "../src/testing/digest.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { Ingest } from "../src/sources/ingest.ts";
import { IndexStore } from "../src/sources/store.ts";
import { ArchiveOrgProvider } from "../src/providers/archiveorg.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { titleKey } from "../src/sources/titles.ts";

/** Titles people recognise, per platform. */
const WANTED: Record<string, string[]> = {
  gb: ["tetris", "super mario land", "pokemon red", "zelda", "wario land"],
  snes: ["super mario world", "zelda", "chrono trigger", "super metroid", "donkey kong"],
  nes: ["super mario bros", "zelda", "metroid", "contra", "mega man"],
};

function useRealNetwork(host: MemoryHost): void {
  (host as unknown as { http: unknown }).http = {
    fetch: async (request: { method?: string; url: string; headers?: Record<string, string> }) => {
      const response = await globalThis.fetch(request.url, {
        method: request.method ?? "GET",
        headers: request.headers ?? {},
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key] = value;
      });
      try {
        return { status: response.status, headers, body: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
      } catch {
        return { status: response.status, headers, body: "", bodyBase64: Buffer.from(bytes).toString("base64") };
      }
    },
    fetchToCache: async (request: { url: string; headers?: Record<string, string>; libraryKey: string; name: string }) => {
      const response = await globalThis.fetch(request.url, { headers: request.headers ?? {} });
      if (!response.ok) throw new Error(`fetchToCache HTTP ${response.status}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      return {
        blob: host.putBlob(bytes),
        size: bytes.length,
        crc32: crc32(bytes),
        md5: md5(bytes),
        sha1: sha1(bytes),
        status: response.status,
      };
    },
  };
}

async function main(): Promise<number> {
  const host = new MemoryHost();
  useRealNetwork(host);
  const store = new IndexStore(host.kv, host);
  const ingest = new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv });
  const provider = new ArchiveOrgProvider(host, { rows: 8 });

  let verified = 0;
  let checked = 0;

  for (const [slug, titles] of Object.entries(WANTED)) {
    if (!PINNED_PLATFORMS.find((platform) => platform.slug === slug)?.url) continue;
    process.stdout.write(`${slug.padEnd(6)} `);
    const step = await ingest.platform(slug);
    if (step.state !== "ingested") {
      console.log(`${step.state}: ${step.detail ?? ""}`);
      continue;
    }
    console.log(`${step.games} games`);

    const games = await store.games(slug, 0, step.games);
    for (const wanted of titles) {
      // Several variants share a title key (regions, revisions); test the first.
      const game = games.find((entry) => titleKey(entry.title).startsWith(wanted));
      const part = game?.parts[0];
      if (!game || !part || (!part.sha1 && !part.crc32)) {
        console.log(`  ${wanted.padEnd(22)} not in catalogue`);
        continue;
      }
      checked += 1;
      const hit = await provider.verified(
        game.title,
        { sha1: part.sha1, crc32: part.crc32, size: part.size },
        { wanted: part.rom },
      );
      if (hit) {
        verified += 1;
        console.log(`  ${wanted.padEnd(22)} verified  (${game.title})`);
      } else {
        console.log(`  ${wanted.padEnd(22)} no match  (${game.title})`);
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }

  console.log(`\n${verified} of ${checked} well-known titles verified by digest`);
  return 0;
}

process.exitCode = await main();
