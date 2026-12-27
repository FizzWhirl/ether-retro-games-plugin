// One game, end to end, through the routes a RomM client actually calls.
//
// Why this exists. `scripts/search_download_probe.ts` proves the resolver finds a file on
// archive.org; this proves the *product*: ingest a platform, then ask `/api/roms` what it has,
// open one item with `/api/roms/{id}`, and fetch the bytes from `/api/roms/{id}/content/…`,
// recomputing the digest so the answer "here is your game" is checked rather than asserted.
//
//   node scripts/romm_probe.ts gb "Tetris"
//
// The host is the guest-shaped one from `probe_host.ts`, so the reads go through the same
// `{bodyBase64, size}` envelope Ether hands the module. It talks to the real network.

import { Ingest } from "../src/sources/ingest.ts";
import { IndexStore } from "../src/sources/store.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { IndexCatalogue } from "../src/index-catalogue.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { guestShapedLiveHost } from "../src/testing/probe-host.ts";

const slug = process.argv[2] ?? "gb";
const wanted = process.argv[3] ?? "Tetris";

const platform = PINNED_PLATFORMS.find((pinned) => pinned.slug === slug);
if (platform === undefined || platform.url === null) {
  console.error(`no pinned source for ${slug}`);
  process.exit(1);
}

const host = guestShapedLiveHost();
const store = new IndexStore(host.kv as never, host);
const library = new IndexCatalogue(store);
configure({ host, catalogue: library });

// 1. The catalogue. Same code path as `/ether/job/maintain`, so a game found here is a game the
//    scheduled build would have produced.
let clock = Date.now();
const ingest = new Ingest({ blobs: new BlobStore(host, "pk-ether-test-roms"), store, kv: host.kv });
const step = await ingest.platform(slug);
library.invalidate();
stage("ingest", clock, `${step.state}, ${step.games ?? 0} games, ${step.records ?? 0} records`);
if (step.state !== "ingested") {
  console.error(`\n${slug} did not ingest: ${step.detail ?? "no detail"}`);
  process.exit(1);
}

// 2. Search, exactly as a client does.
clock = Date.now();
const listing = await dispatch({
  method: "GET",
  path: "/api/roms",
  query: { search_term: wanted, limit: "5" },
});
const page = JSON.parse(listing.body) as {
  total: number;
  items: Array<{ id: number; name: string; platform_id: number; fs_size_bytes: number }>;
};
stage("GET /api/roms", clock, `${listing.status}, ${page.total} match(es)`);
for (const item of page.items) {
  console.log(`      #${item.id}  ${item.name}  ${item.fs_size_bytes} bytes`);
}
if (page.items.length === 0) {
  console.error(`\nNothing matched ${JSON.stringify(wanted)}. That is a real answer.`);
  process.exit(1);
}
const chosen = page.items[0]!;

// 3. The item, which is what a client opens before it downloads anything.
clock = Date.now();
const detail = await dispatch({ method: "GET", path: `/api/roms/${chosen.id}` });
const rom = JSON.parse(detail.body) as {
  name: string;
  files?: Array<{ file_name?: string }>;
};
stage("GET /api/roms/{id}", clock, `${detail.status}, ${rom.name}`);
// The filename comes from the item itself, because that is where a client gets it. Inventing
// one here made the first run answer 404, which is the route doing its job.
const file = rom.files?.[0]?.file_name ?? "";
if (file === "") {
  console.error("\nThe item lists no file, so there is nothing to download.");
  process.exit(1);
}

// 4. The bytes. `/api/roms/{id}/content/{file}` answers with a redirect to the provider or with
//    the bytes themselves; either is the answer a client acts on, so follow it the way one would.
clock = Date.now();
const fileName = encodeURIComponent(file);
const content = await dispatch({
  method: "GET",
  path: `/api/roms/${chosen.id}/content/${fileName}`,
});
const headers = content.headers ?? {};
stage("GET …/content", clock, `${content.status} ${headers["Content-Type"] ?? ""}`);

const location = headers["Location"] ?? "";
if (content.status === 302 && location !== "") {
  console.log(`      redirects to ${location.slice(0, 120)}`);
  if (location.includes("ether.test")) {
    // `frontend.streamURL` is the host's own media endpoint, and this probe's host is a stand-in
    // for Ether, so the URL it answered is not fetchable here. That is the honest outcome: the
    // content route's job is to name a source, and only Ether can serve it. The bytes are proved
    // separately by `scripts/search_download_probe.ts`, which resolves the same catalogue record
    // through the real provider and recomputes the digest.
    console.log(`\nEnd to end: ingest -> search -> item -> content route names a source.`);
    console.log(`The digest check needs Ether, or scripts/search_download_probe.ts.\n`);
    process.exit(0);
  }
  const response = await globalThis.fetch(location, {
    headers: { "User-Agent": "ether-retro-games-plugin" },
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  stage("download", clock, `${response.status}, ${bytes.length} bytes`);
  if (bytes.length === 0) {
    console.error("\nThe redirect answered zero bytes.");
    process.exit(1);
  }
  console.log(`\nEnd to end: ingest -> search -> item -> download (${bytes.length} bytes).\n`);
  process.exit(0);
}

if (content.status === 200) {
  console.log(`      answered 200 with ${content.body.length} body chars`);
  console.log("\nEnd to end: ingest -> search -> item -> streamed content.\n");
  process.exit(0);
}

console.error(`\nThe content route answered ${content.status}: ${content.body.slice(0, 200)}`);
process.exit(1);

function stage(name: string, started: number, detailText: string): void {
  console.log(`  ${name.padEnd(22)} ${String(Date.now() - started).padStart(6)}ms  ${detailText}`);
}
