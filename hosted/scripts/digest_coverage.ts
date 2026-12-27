// Measure tier-1 coverage: how often archive.org publishes a digest that matches ours.
//
// Tier 1 — verify against the provider's own published digest — is the whole reason a
// disc image can resolve inside a viewer budget. Its value depends entirely on a
// number nobody has measured: what fraction of real candidates publish a digest that
// matches the catalogue.
//
//     node hosted/scripts/digest_coverage.ts gb snes gba
//
// It ingests the named platforms from the real pinned sources, then for a sample of
// games asks archive.org for candidates and reports, per game, one of:
//
//   verified     a candidate published the digest we hold  → tier 1, instant
//   mismatch     a candidate published a *different* digest → refused cheaply, no download
//   no-digest    candidates found, none published a digest → tier 2/3 (download or prefetch)
//   not-found    no item held a file of that name          → unresolvable over tier 1
//
// Rate-limited deliberately: this hits a real service and the sample is small.

import { MemoryHost } from "../src/testing/memory-host.ts";
import { crc32, md5, sha1 } from "../src/testing/digest.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { Ingest } from "../src/sources/ingest.ts";
import { IndexStore } from "../src/sources/store.ts";
import { ArchiveOrgProvider } from "../src/providers/archiveorg.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";

/** Games per platform. Small on purpose: a real service, and one call per game. */
const SAMPLE = Number(process.env.SAMPLE ?? 6);

/**
 * Where in the platform's list to start.
 *
 * The first records alphabetically are unreleased prototypes and Japanese-only
 * titles, which is a worst case rather than a representative sample. An offset lands
 * in the mainstream part of a softlist.
 */
const OFFSET = Number(process.env.OFFSET ?? 400);

/**
 * Point a `MemoryHost` at the real network.
 *
 * Only the two transport calls are replaced — `fetch` and `fetchToCache` — because
 * everything downstream of them (the blob cache, `cache.read`, `archive.*`, KV) is
 * already a faithful emulator. `fetchToCache` also digests here, using Node's crypto,
 * which is exactly what the real host does; the guest never sees those bytes.
 */
function useRealNetwork(host: MemoryHost): void {
  const asText = (bytes: Uint8Array, headers: Record<string, string>) => {
    try {
      return { body: new TextDecoder("utf-8", { fatal: true }).decode(bytes) };
    } catch {
      void headers;
      return { body: "", bodyBase64: Buffer.from(bytes).toString("base64") };
    }
  };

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
      return { status: response.status, headers, ...asText(bytes, headers) };
    },
    fetchToCache: async (request: { url: string; headers?: Record<string, string>; libraryKey: string; name: string }) => {
      const response = await globalThis.fetch(request.url, { headers: request.headers ?? {} });
      if (!response.ok) throw new Error(`plugins: fetchToCache HTTP ${response.status} for ${request.url}`);
      const bytes = new Uint8Array(await response.arrayBuffer());
      // Same contract as the host: store the bytes, report the digests, return the ref.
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

type Outcome = "verified" | "mismatch" | "no-digest" | "not-found" | "search-failed";

/** The last path segment, for comparing a published name with the catalogue's. */
function baseName(path: string): string {
  const slash = path.lastIndexOf("/");
  return slash >= 0 ? path.slice(slash + 1) : path;
}

async function main(argv: string[]): Promise<number> {
  const slugs = argv.length > 0 ? argv : ["gb", "snes"];
  const host = new MemoryHost();
  useRealNetwork(host);

  const store = new IndexStore(host.kv, host);
  const ingest = new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv });
  const provider = new ArchiveOrgProvider(host, { rows: 6 });

  const counts: Record<Outcome, number> = {
    verified: 0,
    mismatch: 0,
    "no-digest": 0,
    "not-found": 0,
    "search-failed": 0,
  };
  let discCount = 0;

  for (const slug of slugs) {
    const pinned = PINNED_PLATFORMS.find((platform) => platform.slug === slug);
    if (!pinned?.url) {
      console.log(`${slug.padEnd(8)} no pinned source`);
      continue;
    }
    process.stdout.write(`${slug.padEnd(8)} ingesting… `);
    const step = await ingest.platform(slug);
    if (step.state !== "ingested") {
      console.log(`${step.state}: ${step.detail ?? ""}`);
      continue;
    }

    const games = await store.games(slug, OFFSET, SAMPLE);
    console.log(`${games.length} sampled from ${step.games}`);

    for (const game of games) {
      const part = game.parts[0];
      if (!part || (!part.sha1 && !part.crc32)) {
        console.log(`  ${game.title.slice(0, 40).padEnd(42)}  no digest in catalogue`);
        continue;
      }
      const optical = part.size !== null && part.size > 64 * 1024 * 1024;
      if (optical) discCount += 1;

      // Tier 1 is a digest lookup, so that is what this measures.
      let hit;
      try {
        hit = await provider.verified(
          game.title,
          { sha1: part.sha1, crc32: part.crc32, size: part.size },
          { optical, wanted: part.rom },
        );
      } catch (caught) {
        counts["search-failed"] += 1;
        console.log(`  ${game.title.slice(0, 40).padEnd(42)}  search failed: ${String(caught).slice(0, 40)}`);
        continue;
      }

      if (hit) {
        counts.verified += 1;
        const byName = hit.name.toLowerCase() === baseName(part.rom).toLowerCase();
        console.log(`  ${game.title.slice(0, 40).padEnd(42)}  verified  ${byName ? "name agrees" : `name differs: ${hit.name.slice(0, 24)}`}`);
        // Be a good citizen: one game per 300 ms.
        await new Promise((resolve) => setTimeout(resolve, 300));
        continue;
      }

      // Nothing proved. Was the item merely absent, or present without a digest?
      let candidates = [];
      try {
        candidates = await provider.candidates(game.title, part.rom, { optical });
      } catch {
        counts["search-failed"] += 1;
        console.log(`  ${game.title.slice(0, 40).padEnd(42)}  search failed`);
        continue;
      }
      counts[candidates.length > 0 ? "no-digest" : "not-found"] += 1;
      console.log(`  ${game.title.slice(0, 40).padEnd(42)}  ${candidates.length > 0 ? "no-digest" : "not-found"}`);

      // Be a good citizen: one game per 300 ms.
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }

  const total = Object.values(counts).reduce((sum, value) => sum + value, 0);
  console.log("\n--- tier-1 coverage ---");
  for (const [outcome, count] of Object.entries(counts)) {
    const share = total === 0 ? 0 : (100 * count) / total;
    console.log(`${outcome.padEnd(14)} ${String(count).padStart(4)}  ${share.toFixed(1)}%`);
  }
  console.log(`\n${total} games sampled, ${discCount} over 64 MiB`);
  if (total > 0) {
    const usable = counts.verified;
    console.log(`tier 1 resolves ${((100 * usable) / total).toFixed(1)}% of sampled games with no download`);
  }
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
