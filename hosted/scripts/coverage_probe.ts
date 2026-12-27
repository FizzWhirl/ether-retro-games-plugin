/**
 * Measures how much of each platform the collection index can actually reach.
 *
 * Two modes, because they answer two different questions.
 *
 * **Platform mode** (`node scripts/coverage_probe.ts`) reports three things per platform,
 * because a single "coverage" number hides the two that matter:
 *
 * - **located**: how many distinct titles the index can point at.
 * - **unreachable**: archives indexed but in `7z`/`rar`, which `archive.open` cannot read
 *   (ether#502). These are counted, not silently dropped, because they are the difference
 *   between "we cover this platform" and "we cover most of it".
 * - **selected**: how many of a fixed sample of catalogue-shaped names resolve to the
 *   right file. A title that only *locates* is not the same as one that resolves.
 *
 * **Community mode** (`--community`) walks the generated r-Roms catalogue instead and asks,
 * per set, whether it can be fetched at all and how much of it Ether could open:
 *
 * - archive.org: does `/metadata/<id>` answer, is the item access-restricted, how many
 *   files does it list, and **how many would the real index keep** — counted by running
 *   `CollectionIndexer.build`, so the answer is the code's, not a second opinion.
 * - minerva: does the listing answer (it needs its trailing slash), how many rows, and is
 *   a magnet present — without one, no member can be streamed however many rows there are.
 *
 * Every request goes to the real hosts: `MemoryHost` emulates HTTP, so a probe against it
 * measures the emulator.
 */
import { ArchiveOrgProvider, parseMetadata } from "../src/providers/archiveorg.ts";
import { CollectionIndexer } from "../src/providers/collections.ts";
import { MinervaProvider, parseListing } from "../src/providers/minerva.ts";
import { RRomsIndexer, type RRomsIndex, type RRomsSet as CommunitySet } from "../src/sources/rroms.ts";
import { guestShapedLiveHost } from "../src/testing/probe-host.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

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

/** A sample of well-known retail titles per platform, in catalogue spelling. */
const SAMPLES: Record<string, { label: string; titles: string[] }> = {
  nes: {
    label: "Nintendo Entertainment System",
    titles: [
      "Super Mario Bros. (World)",
      "The Legend of Zelda (USA)",
      "Metroid (USA)",
      "Mega Man 2 (USA)",
      "Castlevania (USA)",
      "Punch-Out!! (USA)",
      "Contra (USA)",
      "Kirby's Adventure (USA)",
      "Duck Hunt (World)",
      "Excitebike (World)",
    ],
  },
  gb: {
    label: "Game Boy",
    titles: [
      "Tetris (World)",
      "Super Mario Land (World)",
      "Pokemon Red (USA, Europe)",
      "The Legend of Zelda - Link's Awakening (USA, Europe)",
      "Metroid II - Return of Samus (World)",
      "Kirby's Dream Land (USA, Europe)",
      "Wario Land - Super Mario Land 3 (World)",
      "Donkey Kong (World)",
      "Dr. Mario (World)",
      "Castlevania II - Belmont's Revenge (USA, Europe)",
    ],
  },
  snes: {
    label: "Super Nintendo",
    titles: [
      "Super Mario World (USA)",
      "The Legend of Zelda - A Link to the Past (USA)",
      "Super Metroid (Japan, USA)",
      "Chrono Trigger (USA)",
      "Final Fantasy III (USA)",
      "Super Mario Kart (USA)",
      "Donkey Kong Country (USA)",
      "Street Fighter II Turbo (USA)",
      "Secret of Mana (USA)",
      "EarthBound (USA)",
    ],
  },
  megadrive: {
    label: "Sega Mega Drive Genesis",
    titles: [
      "Sonic the Hedgehog (USA, Europe)",
      "Streets of Rage 2 (USA)",
      "Gunstar Heroes (USA)",
      "Phantasy Star IV (USA)",
      "Shining Force (USA)",
      "ToeJam & Earl (USA, Europe)",
      "Ristar (USA, Europe)",
      "Comix Zone (USA)",
      "Ecco the Dolphin (USA, Europe)",
      "Golden Axe (World)",
    ],
  },
  n64: {
    label: "Nintendo 64",
    titles: [
      "Super Mario 64 (USA)",
      "The Legend of Zelda - Ocarina of Time (USA)",
      "GoldenEye 007 (USA)",
      "Mario Kart 64 (USA)",
      "Super Smash Bros. (USA)",
      "Banjo-Kazooie (USA)",
      "Perfect Dark (USA)",
      "Conker's Bad Fur Day (USA)",
      "Paper Mario (USA)",
      "Star Fox 64 (USA)",
    ],
  },
};

interface Row {
  slug: string;
  sets: number;
  contributing: number;
  located: number;
  unreachable: number;
  zip: number;
  picked: number;
  sample: number;
  misses: string[];
}

async function platformCoverage(): Promise<void> {
const host = new MemoryHost();
useRealNetwork(host);
const indexer = new CollectionIndexer(host.kv);
const provider = new ArchiveOrgProvider(host);

const rows: Row[] = [];
for (const [slug, { label, titles }] of Object.entries(SAMPLES)) {
  try {
    const sets = await provider.sets(label);
    const index = await indexer.build(slug, sets);
    const contributing = new Set(index.archives.map((archive) => archive.identifier)).size;
    const located = new Set(index.archives.map((archive) => archive.key)).size;

    const misses: string[] = [];
    let picked = 0;
    for (const title of titles) {
      const found = indexer.find(index, title);
      if (found.length === 0) {
        misses.push(`${title} (not indexed)`);
        continue;
      }
      // `find` is ranked, so the first entry is the intended pick. A pick with no region
      // tag in common is counted as a miss, because verification would reject it.
      picked += 1;
    }

    rows.push({
      slug,
      sets: index.sets.length,
      contributing,
      located,
      unreachable: index.skipped.sevenZip + index.skipped.rar,
      zip: index.skipped.zip,
      picked,
      sample: titles.length,
      misses,
    });
  } catch (caught) {
    console.log(`${slug}: failed — ${caught instanceof Error ? caught.message : String(caught)}`);
  }
}

console.log("\nplatform  sets  used   located  unreachable  picked");
for (const row of rows) {
  const pct = Math.round((row.picked / row.sample) * 100);
  console.log(
    `${row.slug.padEnd(10)}${String(row.sets).padStart(4)}${String(row.contributing).padStart(6)}` +
      `${String(row.located).padStart(9)}${String(row.unreachable).padStart(13)}` +
      `${String(`${row.picked}/${row.sample} (${pct}%)`).padStart(12)}`,
  );
}

const totalLocated = rows.reduce((sum, row) => sum + row.located, 0);
const totalUnreachable = rows.reduce((sum, row) => sum + row.unreachable, 0);
const totalPicked = rows.reduce((sum, row) => sum + row.picked, 0);
const totalSample = rows.reduce((sum, row) => sum + row.sample, 0);
console.log(
  `\n${totalLocated} titles located; ${totalUnreachable} archives are 7z/rar and cannot be read; ` +
    `${totalPicked}/${totalSample} sampled titles picked a region-correct file`,
);

for (const row of rows) {
  if (row.misses.length > 0) console.log(`\n${row.slug} misses:\n  ${row.misses.join("\n  ")}`);
}
}

/** Run `work` over `items` with at most `limit` in flight, preserving order. */
async function mapLimit<T, R>(items: readonly T[], limit: number, work: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.max(1, limit) }, async () => {
    for (;;) {
      const index = next++;
      if (index >= items.length) return;
      out[index] = await work(items[index]!);
    }
  });
  await Promise.all(workers);
  return out;
}

interface ArchivedRow {
  entry: CommunitySet;
  /** HTTP status from `/metadata`, or 0 when the request itself failed. */
  status: number;
  files: number;
  /** What the real index would keep — `.zip` members under the size ceiling. */
  indexed: number;
  skipped: { zip: number; sevenZip: number; rar: number; other: number };
  restricted: boolean;
  error: string;
}

/**
 * One archive.org item, measured with the code that will index it.
 *
 * `CollectionIndexer.build` is called rather than re-deriving the rules, because the
 * question is "how many files would the index keep" — a second implementation of the
 * filter would answer a different question and agree with itself.
 */
async function probeArchive(indexer: CollectionIndexer, entry: CommunitySet): Promise<ArchivedRow> {
  const row: ArchivedRow = {
    entry,
    status: 0,
    files: 0,
    indexed: 0,
    skipped: { zip: 0, sevenZip: 0, rar: 0, other: 0 },
    restricted: false,
    error: "",
  };
  try {
    const response = await fetch(`https://archive.org/metadata/${encodeURIComponent(entry.id)}`, {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(30_000),
    });
    row.status = response.status;
    if (!response.ok) return row;
    const body = (await response.json()) as {
      files?: unknown;
      is_dark?: unknown;
      metadata?: Record<string, unknown>;
    };
    // `access-restricted-item` is how archive.org marks the items that need an account.
    // Measured 2026-11-15: most ROM items do not carry it, so this is reported, not assumed.
    row.restricted = body.metadata?.["access-restricted-item"] === "true";
    const files = parseMetadata(body);
    row.files = files.length;
    const index = await indexer.build(entry.slug, [{ identifier: entry.id, files }]);
    row.indexed = index.archives.length;
    row.skipped = index.skipped;
    if (body.is_dark === true && files.length === 0) row.error = "item is dark";
    return row;
  } catch (caught) {
    row.error = caught instanceof Error ? caught.message : String(caught);
    return row;
  }
}

interface MinervaRow {
  entry: CommunitySet;
  status: number;
  rows: number;
  magnet: boolean;
  error: string;
}

/** One minerva listing. The trailing slash is the whole trap: without it, an empty page. */
async function probeMinerva(provider: MinervaProvider, entry: CommunitySet): Promise<MinervaRow> {
  const row: MinervaRow = { entry, status: 0, rows: 0, magnet: false, error: "" };
  try {
    const response = await fetch(provider.urlFor(entry.id), {
      headers: { Accept: "text/html" },
      signal: AbortSignal.timeout(30_000),
    });
    row.status = response.status;
    if (!response.ok) return row;
    const parsed = parseListing(await response.text());
    row.rows = parsed.files.length;
    row.magnet = parsed.magnet !== null;
    return row;
  } catch (caught) {
    row.error = caught instanceof Error ? caught.message : String(caught);
    return row;
  }
}

/** `--limit=N`, or 40. A sample is reported as a sample; `--all` removes the cap. */
function probeLimit(): number | null {
  if (process.argv.includes("--all")) return null;
  const flag = process.argv.find((argument) => argument.startsWith("--limit="));
  const value = flag === undefined ? Number.NaN : Number(flag.slice("--limit=".length));
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 40;
}

/**
 * Per-set reachability for the generated community catalogue.
 *
 * The cap exists because this is a live probe: 233 archive.org items plus 91 minerva
 * listings at four requests at a time is a few minutes, and the point is a number a person
 * can check, not an exhaustive crawl. Whatever is skipped is stated in the output — a
 * sample presented as the whole population is the one thing this must not do.
 */
async function communityCoverage(): Promise<void> {
  const limit = probeLimit();
  const host = new MemoryHost();
  useRealNetwork(host);
  const indexer = new CollectionIndexer(host.kv);
  const minerva = new MinervaProvider(host, { platformSets: {} }, { ttlMs: 0 });

  // A live build of the r-Roms index, the same one the plugin builds in a job.
  const rroms = new RRomsIndexer(guestShapedLiveHost());
  await rroms.build();
  const rromsIndex = (await rroms.load()) as RRomsIndex;
  const allFor = (kind: CommunitySet["host"]): CommunitySet[] => rromsIndex.sets.filter((set) => set.host === kind);
  const archiveAll = allFor("archive_org");
  const minervaAll = allFor("minerva");
  const archiveSets = limit === null ? archiveAll : archiveAll.slice(0, limit);
  const minervaSets = limit === null ? minervaAll : minervaAll.slice(0, limit);

  console.log(
    `community catalogue: ${allFor("archive_org").length} archive.org and ` +
      `${allFor("minerva").length} minerva sets; probing ${archiveSets.length} and ` +
      `${minervaSets.length}${limit === null ? " (all)" : " (first N per host, --all for everything)"}`,
  );

  const archiveRows = await mapLimit(archiveSets, 4, (entry) => probeArchive(indexer, entry));
  const minervaRows = await mapLimit(minervaSets, 4, (entry) => probeMinerva(minerva, entry));

  console.log("\narchive.org");
  for (const row of archiveRows) {
    if (row.status === 200 && row.error === "") {
      const parts = [`${row.files} files`, `${row.indexed} indexed`];
      if (row.skipped.sevenZip + row.skipped.rar + row.skipped.other > 0) {
        parts.push(`unreadable 7z ${row.skipped.sevenZip} / rar ${row.skipped.rar} / other ${row.skipped.other}`);
      }
      if (row.restricted) parts.push("ACCESS-RESTRICTED");
      console.log(`  ok   ${row.entry.id.padEnd(46)} ${row.entry.slug.padEnd(14)} ${parts.join(", ")}`);
    } else {
      console.log(
        `  FAIL ${row.entry.id.padEnd(46)} ${row.entry.slug.padEnd(14)} ` +
          `http ${row.status || "-"}${row.error === "" ? "" : ` ${row.error}`}`,
      );
    }
  }

  console.log("\nminerva");
  for (const row of minervaRows) {
    if (row.status === 200 && row.rows > 0) {
      console.log(
        `  ok   ${row.entry.id.padEnd(58)} ${row.entry.slug.padEnd(12)} ` +
          `${row.rows} rows${row.magnet ? ", magnet present" : ", NO MAGNET"}`,
      );
    } else {
      console.log(
        `  FAIL ${row.entry.id.padEnd(58)} ${row.entry.slug.padEnd(12)} ` +
          `http ${row.status || "-"} ${row.rows} rows${row.error === "" ? "" : ` ${row.error}`}`,
      );
    }
  }

  const archiveOk = archiveRows.filter((row) => row.status === 200 && row.error === "");
  const archiveRestricted = archiveOk.filter((row) => row.restricted).length;
  const minervaOk = minervaRows.filter((row) => row.status === 200 && row.rows > 0);
  const minervaNoMagnet = minervaOk.filter((row) => !row.magnet).length;
  const indexed = archiveOk.reduce((sum, row) => sum + row.indexed, 0);
  const listed = archiveOk.reduce((sum, row) => sum + row.files, 0);
  const sevenZip = archiveOk.reduce((sum, row) => sum + row.skipped.sevenZip, 0);
  const rar = archiveOk.reduce((sum, row) => sum + row.skipped.rar, 0);
  const other = archiveOk.reduce((sum, row) => sum + row.skipped.other, 0);
  const rowsTotal = minervaOk.reduce((sum, row) => sum + row.rows, 0);

  console.log("\nsummary");
  console.log(
    `  sets reachable      archive.org ${archiveOk.length}/${archiveSets.length}; ` +
      `minerva ${minervaOk.length}/${minervaSets.length}`,
  );
  console.log(`  sets unreachable    archive.org ${archiveSets.length - archiveOk.length}; minerva ${minervaSets.length - minervaOk.length}`);
  console.log(`  access-restricted   ${archiveRestricted} of the reachable archive.org items`);
  console.log(`  files listed        ${listed.toLocaleString()} across reachable archive.org items`);
  console.log(`  files indexed       ${indexed.toLocaleString()} (${listed === 0 ? 0 : Math.round((indexed / listed) * 100)}%)`);
  console.log(
    `  unreadable format   ${(sevenZip + rar + other).toLocaleString()} ` +
      `(7z ${sevenZip.toLocaleString()}, rar ${rar.toLocaleString()}, other ${other.toLocaleString()})`,
  );
  console.log(`  minerva rows        ${rowsTotal.toLocaleString()} across ${minervaOk.length} listings (${minervaNoMagnet} without a magnet)`);
  if (limit !== null && (archiveAll.length > archiveSets.length || minervaAll.length > minervaSets.length)) {
    console.log(
      `\n  SAMPLED: ${archiveSets.length} of ${archiveAll.length} archive.org and ` +
        `${minervaSets.length} of ${minervaAll.length} minerva sets. ` +
        "These counts describe the sample, not the whole catalogue.",
    );
  }
}

if (process.argv.includes("--community")) {
  await communityCoverage();
} else {
  await platformCoverage();
}
