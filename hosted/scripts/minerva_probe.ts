// Does a minerva set actually hand a magnet to the operator's debrid?
//
// The user-facing promise is that a game from a minerva r-Roms set reaches the viewer as a
// **debrid** request — Ether's `pattern: "release"` — not as a download this plugin performs. That
// is a claim about a payload shape, so it needs to be checked against a live set rather than
// asserted: a magnet assembled from the wrong field is still a string, still looks plausible, and
// silently resolves to nothing.
//
//   node scripts/minerva_probe.ts gb
//   node scripts/minerva_probe.ts genesis "Sonic the Hedgehog (USA)"

import { MinervaProvider } from "../src/providers/minerva.ts";
import { RRomsIndexer } from "../src/sources/rroms.ts";
import { guestShapedLiveHost } from "../src/testing/probe-host.ts";

const slug = process.argv[2] ?? "gb";
const wanted = process.argv[3];

// The platform's minerva sets, from a live build of the r-Roms index — the same index the plugin
// builds — so this measures what the plugin would read and not a hand-picked path.
const host = guestShapedLiveHost();
const rroms = new RRomsIndexer(host);
await rroms.build();
const sets = (await rroms.setsFor(slug, "minerva")).map((set) => set.id);
if (sets.length === 0) {
  console.error(`no minerva set for ${slug}`);
  process.exit(1);
}

const provider = new MinervaProvider(host, { platformSets: { [slug]: sets } });

console.log(`\n${slug}: ${sets.length} set(s)`);
for (const path of sets) console.log(`  ${path}`);

const answer = await provider.release({ title: wanted ?? "", platformSlug: slug }, { limit: 3 });
console.log(`\nrelease sources: ${answer.sources.length}`);
for (const reason of answer.reasons) console.log(`  reason: ${reason}`);

let ok = 0;
for (const source of answer.sources) {
  const release = (source as { release?: { magnet?: string; file?: string } }).release;
  const magnet = release?.magnet ?? "";
  const file = release?.file ?? "";
  const pattern = (source as { pattern?: string }).pattern ?? "";
  const wellFormed = /^magnet:\?xt=urn:btih:[a-f0-9]{40}/i.test(magnet);
  const hasFile = file !== "";
  const isRelease = pattern === "release";
  if (wellFormed && hasFile && isRelease) ok += 1;
  console.log(
    `  ${isRelease ? "release" : pattern}  ${hasFile ? "file:" + file.slice(0, 44) : "NO FILE"}` +
      `  ${wellFormed ? "magnet:" + magnet.slice(0, 60) + "…" : "MAGNET MALFORMED: " + magnet.slice(0, 60)}`,
  );
}

if (answer.sources.length === 0) {
  console.log("\nNo release source. The reasons above say why — that is a real answer.");
  process.exit(1);
}
if (ok !== answer.sources.length) {
  console.log(`\nFAIL: ${answer.sources.length - ok} of ${answer.sources.length} sources are not a usable debrid handoff`);
  process.exit(1);
}
console.log(`\nPASS: all ${ok} source(s) are \`pattern: "release"\` with a btih magnet and a member file.`);
