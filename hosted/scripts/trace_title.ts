/**
 * Traces one real title from catalogue record to playable source, against live
 * archive.org, inside the real deadline.
 *
 * Run: node scripts/trace_title.ts "Super Mario World (USA)" [budgetSeconds]
 *
 * Why a trace and not a test: every unit test uses a synthetic record and a stubbed
 * host, so nothing proves the *chain* works — index lookup, metadata, download, digest,
 * serve — or that it fits the 5 s `/resolve` budget that `Manager.DeadlineFor` actually
 * grants. This prints each stage with its own timing so a budget overflow is visible as
 * the stage that caused it.
 *
 * The digest used is the one archive.org publishes for the file, which is what a real
 * catalogue would have to agree with. A trace that invents a digest would prove nothing.
 */
import { ArchiveOrgProvider } from "../src/providers/archiveorg.ts";
import { CollectionIndexer, archiveUrl } from "../src/providers/collections.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { resolveItem } from "../src/intake/resolve.ts";
import { viewerDownloadBytes } from "../src/intake/budget.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { LIBRARY_KEY } from "../src/library.ts";

const title = process.argv[2] ?? "Super Mario World (USA)";
const budgetSeconds = Number(process.argv[3] ?? 5);
const MiB = 1024 * 1024;

/**
 * Live network, including `fetchToCache`.
 *
 * The service matters as much as the network here: without it the resolver refuses
 * every archive, so a trace that stubs only `fetch` measures the probe rather than the
 * product. It reports one failure that looks exactly like a catalogue gap
 * ("fetchToCache is not available") which is why it is implemented rather than skipped.
 */
function useRealNetwork(host: MemoryHost): void {
  const fetchImpl = async (request: { method?: string; url: string; headers?: Record<string, string> }) => {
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
  };

  (host as unknown as { http: unknown }).http = {
    fetch: fetchImpl,
    // The host does the download and the digests, so the guest never holds the bytes.
    // Reported in the same shape Ether documents, computed the same way.
    fetchToCache: async (request: { url: string; headers?: Record<string, string> }) => {
      const response = await globalThis.fetch(request.url, { headers: request.headers ?? {} });
      const raw = new Uint8Array(await response.arrayBuffer());
      const bytes = Buffer.from(raw);
      const { createHash } = await import("node:crypto");
      const { crc32 } = await import("../src/sources/crc32.ts");
      // Store it where the cache and archive services read from. Computing digests
      // without storing them made every later read fail with "no such blob", which a
      // trace cannot tell apart from a catalogue gap.
      const blob = host.putBlob(raw);
      return {
        blob,
        size: bytes.length,
        // `crc32` returns the 8-character hex digest already; `.toString(16)` on it was both a
        // type error and a wrong digest, which is how this rotted unnoticed: nothing typechecked
        // `scripts/` until the tsconfig was widened.
        crc32: crc32(bytes),
        md5: createHash("md5").update(bytes).digest("hex"),
        sha1: createHash("sha1").update(bytes).digest("hex"),
        status: response.status,
      };
    },
  } as never;
}

const host = new MemoryHost();
useRealNetwork(host);

const limit = viewerDownloadBytes(budgetSeconds * 1000);
console.log(`Tracing "${title}" with a ${budgetSeconds} s budget (inline limit ${(limit / MiB).toFixed(2)} MiB)\n`);

let stage = performance.now();
const mark = (label: string): void => {
  const now = performance.now();
  console.log(`  ${String((now - stage).toFixed(0)).padStart(5)} ms  ${label}`);
  stage = now;
};

// --- stage 1: locate the file and the digest a catalogue would carry -----------
const provider = new ArchiveOrgProvider(host);
const indexer = new CollectionIndexer(host.kv);

const sets = await provider.sets("Super Nintendo");
mark(`read ${sets.length} sets`);

const index = await indexer.build("snes", sets);
mark(`indexed ${index.archives.length} archives (${index.skipped.sevenZip} 7z + ${index.skipped.rar} rar skipped)`);

const matches = indexer.find(index, title);
if (matches.length === 0) {
  console.log(`\n"${title}" is not in the index, so it cannot resolve at all.`);
  process.exit(1);
}
const chosen = matches[0]!;
console.log(`\n  picked  ${chosen.identifier}/${chosen.name} (${(chosen.size / MiB).toFixed(2)} MiB)`);
if (matches.length > 1) console.log(`          ${matches.length} candidates; this is the highest-ranked`);

// --- stage 2: the record a DAT would hold --------------------------------------
// A DAT describes the **ROM inside** the archive, not the archive. The first version of
// this trace used the zip's own digests and traced a path no catalogue produces: the
// resolver then looked for a member of the archive's size, found none, and reported a
// catalogue gap that was really a bad fixture. Extracting and hashing the member is what
// a DAT ingester does when it builds a record from a set.
const archiveBlob = host.putBlob(
  new Uint8Array(await (await globalThis.fetch(archiveUrl(chosen))).arrayBuffer()),
);
const listed =
  (host.archive.list(archiveBlob) as Array<{ index: number; name: string; size: number }>) ?? [];
const members = listed.filter((entry) => !entry.name.endsWith("/"));
if (members.length === 0) {
  console.log("\n  the archive lists no members");
  process.exit(1);
}
// One game per archive in a No-Intro set, so the largest member is the ROM.
const member = [...members].sort((a, b) => b.size - a.size)[0]!;
// Read in the host's own range cap (1 MiB) rather than asking for the whole member:
// a DAT ingester walks a member too, and a single read past the cap is refused.
const CHUNK = 1 << 20;
const parts: Uint8Array[] = [];
for (let offset = 0; offset < member.size; offset += CHUNK) {
  parts.push(
    host.archive.open(archiveBlob, member.index, {
      offset,
      length: Math.min(CHUNK, member.size - offset),
    }) as Uint8Array,
  );
}
const romBytes = Buffer.concat(parts);
const { createHash } = await import("node:crypto");
const romSha1 = createHash("sha1").update(romBytes).digest("hex");
const { crc32: crc32Of } = await import("../src/sources/crc32.ts");
const crc32 = crc32Of(romBytes);
const size = romBytes.length;
mark(`extracted ${member.name} and hashed it`);
console.log(`          the record is ${member.name}: sha1 ${romSha1.slice(0, 12)}…, crc32 ${crc32}, ${size} bytes`);

// --- stage 3: resolve, timed against the budget ----------------------------------
const blobs = new BlobStore(host, LIBRARY_KEY);
const started = performance.now();
const answer = await resolveItem(
  host,
  blobs,
  provider,
  {
    title,
    platformSlug: "snes",
    parts: [{ rom: member.name, sha1: romSha1, crc32, size }],
  },
  { downloadLimit: limit },
);
const elapsed = performance.now() - started;

console.log("");
for (const reason of answer.reasons.slice(0, 6)) console.log(`  note    ${reason}`);

console.log(`\n  ${answer.sources.length} source(s) in ${(elapsed / 1000).toFixed(2)} s ` +
  `(${elapsed < budgetSeconds * 1000 ? "within" : "OVER"} the ${budgetSeconds} s budget)`);
for (const source of answer.sources) {
  console.log(`    pattern=${source.pattern} blobRef=${source.blobRef ? "yes" : "no"} size=${source.size ?? "?"}`);
}

// The point of the trace: a resolve that succeeds after the deadline is a failure the
// client never sees, so it is reported as one.
if (answer.sources.length === 0) {
  console.log("\n  VERDICT: not servable on a first request — this title needs a prefetch.");
} else if (elapsed > budgetSeconds * 1000) {
  console.log("\n  VERDICT: servable, but it would have been killed by the host's deadline.");
} else {
  console.log("\n  VERDICT: plays on first request.");
}
