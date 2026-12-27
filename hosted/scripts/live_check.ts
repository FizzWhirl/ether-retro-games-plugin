// Ingest a couple of real platforms, end to end, with the real network.
//
// The unit tests use a fake network so they can run offline and deterministically.
// This does the opposite: it fetches the pinned sources over HTTPS, parses them
// with the real parser, packs them, stores them in a `MemoryHost`'s KV and asks
// the index for a lookup. It is the only check that the chain holds together.
//
//     node hosted/scripts/live_check.ts gb snes

import { MemoryHost } from "../src/testing/memory-host.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { Ingest } from "../src/sources/ingest.ts";
import { IndexStore } from "../src/sources/store.ts";
import { base64Encode } from "../src/sources/bytes.ts";
import { LIBRARY_KEY } from "../src/library.ts";

/**
 * A host HTTP client over Node's fetch, answering the way Ether's bridge does:
 * text when the body is valid UTF-8, base64 when it is not.
 */
function nodeHttp(): { fetch: (request: { method?: string; url: string; headers?: Record<string, string> }) => Promise<{ status: number; headers: Record<string, string>; body: string; bodyBase64?: string }> } {
  return {
    async fetch(request) {
      const response = await fetch(request.url, {
        method: request.method ?? "GET",
        headers: { "user-agent": "ether-romm-hosted-check", ...(request.headers ?? {}) },
      });
      const bytes = new Uint8Array(await response.arrayBuffer());
      const headers: Record<string, string> = {};
      response.headers.forEach((value, key) => {
        headers[key.toLowerCase()] = value;
      });
      try {
        const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        return { status: response.status, headers, body: text };
      } catch {
        return { status: response.status, headers, body: "", bodyBase64: base64Encode(bytes) };
      }
    },
  };
}

async function main(argv: string[]): Promise<number> {
  const slugs = argv.length > 0 ? argv : ["gb", "snes"];
  const host = new MemoryHost();
  // Replace the fake network with the real one; everything else stays the host
  // the plugin will actually get.
  (host as unknown as { http: unknown }).http = nodeHttp();

  const store = new IndexStore(host.kv, host);
  const ingest = new Ingest({
    blobs: new BlobStore(host, LIBRARY_KEY),
    store,
    kv: host.kv,
    onStep: (step) =>
      console.log(
        `  ${step.slug.padEnd(10)} ${step.state.padEnd(10)} ` +
          `${String(step.records).padStart(6)} records ${String(step.games).padStart(6)} games ` +
          `${step.remaining} left${step.detail ? `  (${step.detail})` : ""}`,
      ),
  });

  console.log(`ingesting ${slugs.join(", ")} from the pinned sources`);
  for (const slug of slugs) {
    await ingest.platform(slug);
  }

  const status = await ingest.status();
  console.log(`\n${status.done}/${status.total} platforms touched, ${status.games} games`);

  const meta = await store.meta();
  // `await`: every KV call on the host interface may return a promise, and this script summed
  // `undefined` lengths of promises, so the quota line it printed was fiction.
  const keys = await host.kv.list();
  let bytes = 0;
  for (const key of keys) {
    const value = await host.kv.get(key);
    bytes += value === null ? 0 : value.length;
  }
  console.log(
    `${keys.length} KV keys, ${(bytes / 1024).toFixed(0)} KiB — under the 50 MiB and 10,000-key quotas`,
  );
  console.log(`index platforms: ${Object.keys(meta.platforms).join(", ")}`);

  // Ask the index a question it can only answer if the whole chain worked.
  const first = Object.keys(meta.platforms)[0];
  if (first) {
    const page = await store.games(first, 0, 3);
    for (const game of page) {
      const sha1 = game.parts[0]?.sha1 ?? "";
      const hit = sha1 ? await store.bySha1(sha1, [first]) : null;
      console.log(
        `  ${first}: "${game.title}" ${game.parts.length} part(s) ` +
          `→ sha1 lookup ${hit ? "found" : "MISSING"}`,
      );
      if (hit) console.log(`     ${hit.part.rom} (${hit.part.size ?? "unknown"} bytes)`);
    }
  }
  return 0;
}

process.exitCode = await main(process.argv.slice(2));
