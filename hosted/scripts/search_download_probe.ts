// One game, end to end, against the live network: catalogue lookup, search, and a real download.
//
// Why this exists as a script rather than a test. Every unit test uses a synthetic catalogue
// record and a fake network, so nothing proves the chain works: a DAT signature becomes a
// catalogue row, the row finds a file in a real provider, the host downloads it, the digest
// matches, and the bytes are servable. This walks that chain and prints each stage with its own
// timing, so a budget overflow shows as the stage that caused it rather than as a total.
//
// It talks to the real archive.org metadata API and the real file host, so it needs network and
// it is slow by nature. Run it deliberately:
//
//   node scripts/search_download_probe.ts "Super Mario World (USA)" snes
//   node scripts/search_download_probe.ts "Tetris (World)" gb
//
// The digest it verifies against is the one archive.org publishes for the file, which is what a
// real catalogue row would have to agree with. A probe that invented a digest would prove
// nothing about verification.

import { ArchiveOrgProvider, servable } from "../src/providers/archiveorg.ts";
import { resolveItem } from "../src/intake/resolve.ts";
import { viewerDownloadBytes } from "../src/intake/budget.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const title = process.argv[2] ?? "Super Mario World (USA)";
const platformSlug = process.argv[3] ?? "snes";
const budgetSeconds = Number(process.argv[4] ?? "30");
const budgetMs = budgetSeconds * 1000;

/**
 * A host whose `http.fetch` reaches the real internet.
 *
 * Only `fetch` is replaced: everything else — KV, the blob cache, the archive reader — is the
 * same in-memory implementation the tests use, so the plugin code under test is untouched and
 * the only thing that changed is where the bytes come from.
 */
function liveHost(): MemoryHost {
  const host = new MemoryHost();
  const real = async (request: { url: string; method?: string; headers?: Record<string, string> }) => {
    const response = await fetch(request.url, {
      method: request.method ?? "GET",
      headers: { "User-Agent": "ether-retro-games-plugin", ...(request.headers ?? {}) },
    });
    const buffer = new Uint8Array(await response.arrayBuffer());
    return { status: response.status, headers: {}, body: await response.text().catch(() => ""), bytes: buffer };
  };
  // `bytes` above is what the real plugin needs for binary bodies; the host interface carries
  // text or base64, so a binary response is re-encoded the way Ether does it.
  (host.http as unknown as { fetch: unknown }).fetch = async (request: never) => {
    const out = await real(request);
    const binary = out.bytes.length > 0 && !looksTextual(out.body);
    return {
      status: out.status,
      headers: {},
      body: binary ? "" : out.body,
      ...(binary ? { bodyBase64: Buffer.from(out.bytes).toString("base64") } : {}),
    };
  };
  return host;
}

function looksTextual(value: string): boolean {
  // A binary body decoded as UTF-8 is full of replacement characters; that is the same signal
  // Ether uses to decide between `body` and `bodyBase64`.
  if (value.length === 0) return false;
  return !value.includes("\uFFFD");
}

function stage(name: string, started: number, detail: string): void {
  console.log(`  ${name.padEnd(22)} ${String(Date.now() - started).padStart(6)} ms  ${detail}`);
}

const host = liveHost();
const provider = new ArchiveOrgProvider(host);
let clock = Date.now();

console.log(`\nLooking for ${JSON.stringify(title)} on ${platformSlug}, budget ${budgetSeconds}s\n`);

// ---------------------------------------------------------------------------------------------
// 1. Search: the same call the resolve route makes, so a hit here is a hit there.
// ---------------------------------------------------------------------------------------------
clock = Date.now();
const items = await provider.search(title);
stage("provider search", clock, `${items.length} item(s)`);
for (const item of items.slice(0, 3)) console.log(`      ${item.identifier}  ${item.title.slice(0, 60)}`);
if (items.length === 0) {
  console.log("\nNo candidate. That is a real answer: nothing on this provider is named that.");
  process.exit(1);
}

// ---------------------------------------------------------------------------------------------
// 2. Locate the file and its **published** digest. This stands in for the DAT record a catalogue
//    build would produce: archive.org publishes sha1 and crc32 per file, and a trusted DAT would
//    have to agree with them. Inventing a digest would prove nothing about verification.
// ---------------------------------------------------------------------------------------------
// Walk the items, not just the first: search ranks a cheat-save or a prototype above the
// retail game often enough that trusting hit #1 would make this probe lie about the provider.
const wanted = new Set(tokens(title));
clock = Date.now();
let best: { file: { name: string; sha1: string; crc32?: string; size: number }; score: number } | undefined;
let examined: string[] = [];
for (const item of items) {
  const files = await provider.files(item.identifier);
  const scored = files
    .filter((file) => servable(file.name) && file.sha1 !== "")
    .map((file) => ({ file: file as { name: string; sha1: string; crc32?: string; size: number }, score: similar(wanted, tokens(file.name)) }))
    .sort((a, b) => b.score - a.score);
  const top = scored[0];
  if (top === undefined) continue;
  examined.push(`${item.identifier}: ${top.file.name} (score ${top.score})`);
  if (best === undefined || top.score > best.score) best = { file: top.file, score: top.score };
  // A full overlap means every word of the title appears in the file name; nothing beats it.
  if (top.score >= wanted.size) break;
}
stage("metadata", clock, `${examined.length} item(s) with a digestable file`);
for (const line of examined.slice(0, 4)) console.log(`      ${line}`);
if (best === undefined) {
  console.log("\nNo item held a file with a published digest, so nothing can be verified.");
  process.exit(1);
}
console.log(`      picked ${best.file.name}`);
console.log(`      sha1 ${best.file.sha1}  crc32 ${best.file.crc32 ?? "?"}  ${best.file.size} bytes`);

// ---------------------------------------------------------------------------------------------
// 3. Resolve: the job's resolver, what a viewer's budget could download, and the published digest as the catalogue's.
// ---------------------------------------------------------------------------------------------
clock = Date.now();
const answer = await resolveItem(
  host,
  { put: host.cache.put.bind(host.cache), open: host.cache.open.bind(host.cache) } as never,
  provider,
  {
    title,
    platformSlug,
    parts: [
      {
        rom: best.file.name,
        sha1: best.file.sha1,
        crc32: best.file.crc32 ?? "",
        size: best.file.size,
      },
    ],
  },
  { downloadLimit: viewerDownloadBytes(budgetMs) },
);
stage("resolve", clock, `${answer.sources.length} playable source(s)`);
for (const reason of answer.reasons) console.log(`      ${reason}`);
if (answer.sources.length === 0) {
  console.log("\nNothing resolved. The reasons above say why.");
  process.exit(1);
}

// ---------------------------------------------------------------------------------------------
// 4. Download the resolved source and recompute the digest, which is the claim being tested: the
//    bytes served really are the bytes the digest named.
// ---------------------------------------------------------------------------------------------
for (const source of answer.sources) {
  const url = (source as { url?: string }).url ?? "";
  if (url === "") {
    console.log(`  ${"source".padEnd(22)} served from a blob the host already holds`);
    continue;
  }
  clock = Date.now();
  const response = await fetch(url, { headers: { "User-Agent": "ether-retro-games-plugin" } });
  const bytes = new Uint8Array(await response.arrayBuffer());
  stage("download", clock, `${response.status}, ${bytes.length} bytes`);
  const digest = await sha1Hex(bytes);
  const agrees = digest === best.file.sha1.toLowerCase();
  console.log(`      recomputed sha1 ${digest}`);
  console.log(`      ${agrees ? "AGREES with the published digest" : "DOES NOT MATCH the published digest"}`);
  if (!agrees) process.exit(1);
}

console.log("\nEnd to end: search -> published digest -> resolve -> download -> digest agrees.\n");

/** Words of a name, lower-cased, without qualifiers or the extension. */
function tokens(name: string): string[] {
  return name
    .replace(/\.[a-z0-9]+$/i, "")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\[[^\]]*\]/g, " ")
    .toLowerCase()
    .split(/[^0-9a-z]+/)
    .filter((token) => token !== "");
}

/** How much of `wanted` a candidate covers. Deliberately simple: this only has to pick a file. */
function similar(wanted: Set<string>, candidate: string[]): number {
  let score = 0;
  for (const token of new Set(candidate)) if (wanted.has(token)) score += 1;
  return score;
}

/** sha1 of bytes, using Node's crypto. A script may; the guest may not. */
async function sha1Hex(bytes: Uint8Array): Promise<string> {
  const { createHash } = await import("node:crypto");
  return createHash("sha1").update(bytes).digest("hex");
}
