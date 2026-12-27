/**
 * Builds a platform's collection index against live archive.org and shows what won.
 *
 * Run: node scripts/index_probe.ts "Super Nintendo" [platformSlug]
 *
 * Built after two things went wrong by assumption. First, ranking a set newest-first only
 * means something if archive.org really publishes several builds of the same pack — this
 * counts them. Second, `MemoryHost` emulates HTTP, so a probe against it reports whatever
 * the emulator can answer; every request here goes to the real archive.org.
 */
import { ArchiveOrgProvider } from "../src/providers/archiveorg.ts";
import { CollectionIndexer } from "../src/providers/collections.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

const label = process.argv[2] ?? "Super Nintendo";
const slug = process.argv[3] ?? "snes";

/** Keep the emulated KV but send HTTP to the real archive.org. */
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
        return {
          status: response.status,
          headers,
          body: new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        };
      } catch {
        return {
          status: response.status,
          headers,
          body: "",
          bodyBase64: Buffer.from(bytes).toString("base64"),
        };
      }
    },
  } as never;
}

const host = new MemoryHost();
useRealNetwork(host);

const sets = await new ArchiveOrgProvider(host).sets(label);
console.log(`${sets.length} set(s) found for "${label}"\n`);

const index = await new CollectionIndexer(host.kv).build(slug, sets);

// Which sets actually contributed. A set that ranked first but has no readable archive is
// why the build date is reported from the archives rather than from the search order.
const counts = new Map<string, { count: number; published: string }>();
for (const archive of index.archives) {
  const seen = counts.get(archive.identifier);
  if (seen) seen.count += 1;
  else counts.set(archive.identifier, { count: 1, published: archive.published });
}
for (const [identifier, info] of [...counts].sort((a, b) => b[1].count - a[1].count)) {
  console.log(`  ${String(info.count).padStart(5)}  ${info.published || "(undated)"}  ${identifier}`);
}

const silent = index.sets.filter((identifier) => !counts.has(identifier));
if (silent.length > 0) {
  // Not a failure: a BIOS item, a Wii U virtual-console set, or an all-7z pack contributes
  // nothing readable and is correctly skipped.
  console.log(`\n${silent.length} set(s) contributed nothing: ${silent.join(", ")}`);
}

console.log(`\narchives ${index.archives.length} from ${counts.size} contributing set(s)`);
console.log(`skipped ${JSON.stringify(index.skipped)}`);
const newest = index.archives[0];
console.log(`newest contributing build: ${newest?.published ?? "(none)"} (${newest?.identifier ?? "n/a"})`);
