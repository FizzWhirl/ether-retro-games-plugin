// Would a collection index beat title search? Measured the honest way.
//
// Two mistakes are easy here and both give a useless "0%":
//
//  1. **Searching a collection by a game title cannot work.** A No-Intro set is indexed
//     under the *set's* name ("Sega - Master System - Mark III No-Intro 2024-03-08"),
//     not the names of the thousand games inside it. So for a set member the answer to
//     "would search find this?" is **no, by construction** — which is exactly why an
//     index would be needed.
//  2. **Downloading every candidate to check it is too slow to measure anything.** A
//     set names its per-game archives after the games, so the file *list* is enough to
//     find the candidate; only that one archive is downloaded and verified.
//
//     node hosted/scripts/collection_probe.ts gb snes nes
//
// Reports, per sampled game: served by the four-tier resolve, reachable only through a
// set, or neither.

import { MemoryHost } from "../src/testing/memory-host.ts";
import { crc32, md5, sha1 } from "../src/testing/digest.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { Ingest } from "../src/sources/ingest.ts";
import { IndexStore } from "../src/sources/store.ts";
import { ArchiveOrgProvider, inspectable } from "../src/providers/archiveorg.ts";
import { resolveItem } from "../src/intake/resolve.ts";
import { verifyInArchive } from "../src/sources/verify.ts";
import { LIBRARY_KEY } from "../src/library.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { titleKey } from "../src/sources/titles.ts";

const SAMPLE = Number(process.env.SAMPLE ?? 10);
const OFFSET = Number(process.env.OFFSET ?? 600);

/** A name reduced to comparable words, with region/revision noise removed. */
function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/\.(zip|7z|rar)$/, "")
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\b(usa|europe|japan|world|rev|en|fr|de|es|it|beta|proto|prototype|unl|aftermarket)\b/g, " ")
    .trim()
    .split(/\s+/)
    .filter((word) => word !== "");
}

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
    fetchToCache: async (request: { url: string; headers?: Record<string, string>; libraryKey: string }) => {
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

async function json(url: string): Promise<unknown> {
  const response = await globalThis.fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status} ${url}`);
  return response.json();
}

function searchUrl(query: string, rows: number): string {
  const params = new URLSearchParams();
  params.set("q", query);
  for (const field of ["identifier", "title"]) params.append("fl[]", field);
  params.set("rows", String(rows));
  params.set("output", "json");
  return `https://archive.org/advancedsearch.php?${params.toString()}`;
}

async function identifiers(query: string, rows: number): Promise<Array<{ identifier: string; title: string }>> {
  const body = (await json(searchUrl(query, rows))) as {
    response?: { docs?: Array<{ identifier: string; title?: string }> };
  };
  return (body.response?.docs ?? []).map((doc) => ({ identifier: doc.identifier, title: doc.title ?? "" }));
}

/** One file inside a set. */
interface SetFile {
  name: string;
  size: number;
  identifier: string;
}

/**
 * The per-game archives of the sets that describe a platform.
 *
 * Found by the platform's *set name*, which is how archive.org indexes them. Read from
 * `/metadata` — no download — because a set names its files after its games.
 */
async function setFiles(platformLabel: string): Promise<SetFile[]> {
  const sets = await identifiers(
    `mediatype:software AND (title:(No-Intro) OR collection:(softwarecapsules_consoles) OR collection:(redump)) AND title:(${platformLabel})`,
    8,
  );
  const out: SetFile[] = [];
  for (const set of sets) {
    let meta;
    try {
      meta = (await json(`https://archive.org/metadata/${encodeURIComponent(set.identifier)}`)) as {
        files?: Array<Record<string, unknown>>;
      };
    } catch {
      continue;
    }
    for (const file of meta.files ?? []) {
      if (typeof file.name !== "string" || !inspectable(file.name)) continue;
      const size = Number(file.size);
      // Only archives small enough to fetch and inspect inside a request are useful.
      if (!Number.isFinite(size) || size <= 0 || size > 32 * 1024 * 1024) continue;
      out.push({ name: file.name, size, identifier: set.identifier });
    }
  }
  return out;
}

async function main(argv: string[]): Promise<number> {
  const slugs = argv.length > 0 ? argv : ["gb", "snes"];
  const host = new MemoryHost();
  useRealNetwork(host);
  const store = new IndexStore(host.kv, host);
  const ingest = new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv });
  const provider = new ArchiveOrgProvider(host, { rows: 8 });
  const blobs = new BlobStore(host, LIBRARY_KEY);

  let sampled = 0;
  let viaResolve = 0;
  let viaCollection = 0;
  let nothing = 0;

  for (const slug of slugs) {
    const pinned = PINNED_PLATFORMS.find((platform) => platform.slug === slug);
    if (!pinned?.url) continue;
    process.stdout.write(`${slug.padEnd(6)} `);
    const step = await ingest.platform(slug);
    if (step.state !== "ingested") {
      console.log(`${step.state}`);
      continue;
    }

    const gameFiles = await setFiles(pinned.label);
    console.log(`${gameFiles.length} set archives`);

    const games = await store.games(slug, OFFSET, SAMPLE);
    for (const game of games) {
      const part = game.parts[0];
      if (!part || (!part.sha1 && !part.crc32)) continue;
      sampled += 1;

      // 1. What playback would do, with all four tiers.
      const answer = await resolveItem(host, blobs, provider, {
        title: game.title,
        parts: [{ rom: part.rom, sha1: part.sha1, crc32: part.crc32, size: part.size }],
        optical: part.size !== null && part.size > 64 * 1024 * 1024,
      }, { downloadLimit: 32 * 1024 * 1024 });
      if (answer.sources[0]) {
        viaResolve += 1;
        console.log(`  ${game.title.slice(0, 34).padEnd(36)} resolve`);
        await new Promise((resolve) => setTimeout(resolve, 200));
        continue;
      }

      // 2. Would a set index have had it? The set names its files after its games, so
      //    compare names first and verify only the one that agrees.
      const wanted = words(titleKey(game.title));
      const candidate = gameFiles.find((file) => {
        const have = words(file.name);
        return wanted.length > 0 && wanted.every((word) => have.includes(word));
      });

      if (candidate && part.crc32 && part.size !== null) {
        const verdict = await verifyInArchive(
          blobs,
          { sha1: "", crc32: part.crc32, size: part.size },
          `https://archive.org/download/${encodeURIComponent(candidate.identifier)}/${encodeURIComponent(candidate.name)}`,
          { name: candidate.name },
        );
        if (verdict.ok) {
          viaCollection += 1;
          console.log(`  ${game.title.slice(0, 34).padEnd(36)} COLLECTION ONLY (${candidate.identifier})`);
          await new Promise((resolve) => setTimeout(resolve, 200));
          continue;
        }
      }

      nothing += 1;
      console.log(
        `  ${game.title.slice(0, 34).padEnd(36)} nothing${candidate ? " (name matched, digest did not)" : ""}`,
      );
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  const pct = (n: number) => `${((100 * n) / Math.max(1, sampled)).toFixed(1)}%`;
  console.log("\n--- search vs set index ---");
  console.log(`sampled              ${sampled}`);
  console.log(`resolved (4 tiers)   ${viaResolve}  ${pct(viaResolve)}`);
  console.log(`collection only      ${viaCollection}  ${pct(viaCollection)}`);
  console.log(`nothing              ${nothing}  ${pct(nothing)}`);
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
