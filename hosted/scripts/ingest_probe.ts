// One platform, ingested for real, through the guest's data envelope.
//
// Why a script and not a test. `test/hostenvelope.test.ts` proves the boundary with a synthetic
// DAT; the thing that failed on a real install was the whole chain — fetch a pinned source over
// the network, hand its bytes to the guest-shaped reader, parse, group, and write an index. This
// walks that chain for one platform and prints what landed.
//
//   node scripts/ingest_probe.ts gb
//   node scripts/ingest_probe.ts amiga
//
// It talks to the real network, so run it deliberately.

import { Ingest } from "../src/sources/ingest.ts";
import { IndexStore } from "../src/sources/store.ts";
import { BlobStore } from "../src/sources/blob.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { guestShapedLiveHost } from "../src/testing/probe-host.ts";

const slug = process.argv[2] ?? "gb";
const platform = PINNED_PLATFORMS.find((pinned) => pinned.slug === slug);
if (platform === undefined) {
  console.error(`no pinned source for ${slug}`);
  process.exit(1);
}

const host = guestShapedLiveHost();const started = Date.now();
const ingest = new Ingest({
  blobs: new BlobStore(host, "pk-ether-test-roms"),
  store: new IndexStore(host.kv as never, host),
  kv: host.kv,
});

if (platform.format === "none") {
  console.error(`${slug} has no pinned source`);
  process.exit(1);
}

console.log(`\nIngesting ${platform.label} (${slug}) from ${platform.url}\n`);
const step = await ingest.platform(slug);
console.log(`  state   ${step.state}`);
if (step.detail) console.log(`  detail  ${step.detail}`);
console.log(`  games   ${step.games ?? 0}`);
console.log(`  records ${step.records ?? 0}`);
console.log(`  ${Date.now() - started} ms`);

const status = await ingest.status();
const mine = status.platforms[slug];
console.log(`  stored  ${mine?.state ?? "?"} (${mine?.games ?? 0} games in the index)`);
process.exit(step.state === "ingested" && (step.records ?? 0) > 0 ? 0 : 1);
