// Read RetroAchievements' patches for the platforms `RA_PATCH_PLATFORMS` names, resuming from what the
// last run read (ADR-0101, `src/sources/rapatches.ts`).
//
// One file, `rapatches.scan.json.gz`, keeps:
//   - the RAPatches commit last read, and the ZIPs its tree holds in the listed folders, by path, with
//     their git blob id;
//   - each RetroAchievements game's hashes (`API_GetGameHashes`), for every game id a ZIP's name starts
//     with (`2921-the.zip`), asked again after {@link GAME_FOR_DAYS} days;
//   - each ZIP's BPS and UPS members and what their footers say, by blob id: a ZIP is downloaded only
//     when its bytes are new.
// RetroAchievements is asked once a second; reading stops at the deadline and the next build carries
// on. The first read of SNES, GBA and Mega Drive is about 1,800 games and 4 GB of ZIPs.
//
//   RA_API_KEY=… node scripts/rapatches-scan.ts <scan-dir> <minutes>
//
// The key goes in the `y` query parameter only (RetroAchievements takes it nowhere else), and no URL
// holding it is ever printed.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gunzipSync, gzipSync } from "node:zlib";

import { patchFooter, type PatchFooter } from "../src/sources/patch.ts";
import { RA_PATCH_KINDS, RA_PATCH_PLATFORMS, RAPATCHES_REPO, raPatchUrl, type RaPatch } from "../src/sources/rapatches.ts";
import { zipDirectory, zipMemberBytes } from "../src/testing/digest.ts";
import { raKey } from "./catalogue-retroachievements.ts";

/** One hash RetroAchievements links to a game, and the RAPatches path of the ZIP that makes it. */
export interface ScanHash {
  name: string;
  md5: string;
  labels: string[];
  path: string | null;
}

/** What the scan holds (`build-catalogue.ts` reads the same shape). */
export interface RaPatchScan {
  commit: string;
  /** The listed folders' ZIPs at `commit`: path to git blob id. */
  paths: Record<string, string>;
  /** RetroAchievements' hashes by game id, and when they were asked. */
  games: Record<string, { at: string; hashes: ScanHash[] }>;
  /** Each ZIP's patches by blob id, or why it could not be read. */
  zips: Record<string, { members: Array<{ name: string } & PatchFooter> } | { error: string }>;
}

export const RA_SCAN_NAME = "rapatches.scan.json.gz";

/** How long a game's hashes are kept before RetroAchievements is asked again. */
const GAME_FOR_DAYS = 30;
const RA_SPACING_MS = 1_000;
const HASHES_URL = "https://retroachievements.org/API/API_GetGameHashes.php";

export function readRaScan(dir: string): RaPatchScan {
  const path = join(dir, RA_SCAN_NAME);
  if (!existsSync(path)) return { commit: "", paths: {}, games: {}, zips: {} };
  return JSON.parse(gunzipSync(readFileSync(path)).toString("utf8")) as RaPatchScan;
}

function writeRaScan(dir: string, scan: RaPatchScan): void {
  writeFileSync(join(dir, RA_SCAN_NAME), gzipSync(JSON.stringify(scan)));
}

/** The RAPatches path a `PatchUrl` names, or null for one elsewhere. */
export function patchPath(url: string | null | undefined): string | null {
  const match = /^https:\/\/github\.com\/RetroAchievements\/RAPatches\/raw\/(?:refs\/heads\/)?main\/(.+)$/.exec(url ?? "");
  if (match === null) return null;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
}

/** The RetroAchievements game a ZIP is named for: `2921-the.zip` is game 2921. */
export function gameOfPath(path: string): number | null {
  const match = /^(\d+)-/.exec(path.slice(path.lastIndexOf("/") + 1));
  return match === null ? null : Number(match[1]);
}

/** The listed platform and kind of a RAPatches path, or null for a folder not listed. */
export function folderOf(path: string): { slug: string; kind: "hack" | "translation" } | null {
  const [folder, category] = path.split("/");
  const slug = Object.entries(RA_PATCH_PLATFORMS).find(([, name]) => name === folder)?.[0];
  const kind = category === undefined ? undefined : RA_PATCH_KINDS[category];
  return slug === undefined || kind === undefined || !/\.zip$/i.test(path) ? null : { slug, kind };
}

/** A name without its extension: a short one starting with a letter, so `Hack v1.2` keeps its version. */
const stem = (name: string): string => name.replace(/\.[a-z][a-z0-9]{0,3}$/i, "");
const squash = (name: string): string => stem(name).toLowerCase().replace(/[^a-z0-9]+/g, "");
/** Also without a version tag (`(v1.0)`), which RAPatches' file names carry and RetroAchievements' often do not. */
const looser = (name: string): string => squash(stem(name).replace(/\((?:v|rev\s*)[0-9][^)]*\)/gi, ""));

/**
 * Which member of a ZIP makes each hash: the only one for the only hash, else the member of the same
 * name, with or without a version tag. A hash or a member matched twice is left out: nothing says which.
 */
export function matchMembers<M extends { name: string }>(members: readonly M[], hashes: readonly ScanHash[]): Array<[ScanHash, M]> {
  if (members.length === 1 && hashes.length === 1) return [[hashes[0]!, members[0]!]];
  const out: Array<[ScanHash, M]> = [];
  const taken = new Map<M, number>();
  const pairs: Array<[ScanHash, M]> = [];
  for (const hash of hashes) {
    for (const key of [squash, looser]) {
      const found = members.filter((member) => key(member.name) === key(hash.name));
      if (found.length === 1) {
        pairs.push([hash, found[0]!]);
        taken.set(found[0]!, (taken.get(found[0]!) ?? 0) + 1);
        break;
      }
      if (found.length > 1) break;
    }
  }
  for (const pair of pairs) if (taken.get(pair[1]) === 1) out.push(pair);
  return out;
}

/** The scan's patches by platform: each matched member of a listed ZIP, whose hash needs nothing beside the ROM. */
export function raPatchesFromScan(scan: RaPatchScan): Record<string, RaPatch[]> {
  const byPath = new Map<string, Array<{ game: number; hash: ScanHash }>>();
  for (const [game, entry] of Object.entries(scan.games)) {
    for (const hash of entry.hashes) {
      if (hash.path === null || hash.labels.includes("msu1") || !/^[0-9a-f]{32}$/i.test(hash.md5)) continue;
      byPath.set(hash.path, [...(byPath.get(hash.path) ?? []), { game: Number(game), hash }]);
    }
  }
  const out: Record<string, RaPatch[]> = {};
  for (const [path, blob] of Object.entries(scan.paths).sort(([a], [b]) => a.localeCompare(b))) {
    const folder = folderOf(path);
    const zip = scan.zips[blob];
    const linked = byPath.get(path) ?? [];
    if (folder === null || zip === undefined || "error" in zip || linked.length === 0) continue;
    for (const [hash, member] of matchMembers(zip.members, linked.map((entry) => entry.hash))) {
      const game = linked.find((entry) => entry.hash === hash)!.game;
      (out[folder.slug] ??= []).push({ path, member: member.name, kind: folder.kind, game, name: stem(hash.name), md5: hash.md5.toLowerCase(), ...footerOf(member) });
    }
  }
  return out;
}

function footerOf(member: PatchFooter): PatchFooter {
  return { format: member.format, sourceSize: member.sourceSize, targetSize: member.targetSize, sourceCrc32: member.sourceCrc32, targetCrc32: member.targetCrc32 };
}

/** A ZIP's BPS and UPS members and their footers. */
export function zipPatches(bytes: Uint8Array): Array<{ name: string } & PatchFooter> {
  const out: Array<{ name: string } & PatchFooter> = [];
  zipDirectory(bytes).forEach((record, index) => {
    if (!/\.(bps|ups)$/i.test(record.name)) return;
    const footer = patchFooter(zipMemberBytes(bytes, index));
    if (footer !== null) out.push({ name: record.name, ...footer });
  });
  return out;
}

async function main(): Promise<void> {
  const [dir, minutesText] = process.argv.slice(2);
  if (dir === undefined || minutesText === undefined) {
    console.error("usage: RA_API_KEY=… node scripts/rapatches-scan.ts <scan-dir> <minutes>");
    process.exit(2);
  }
  const key = raKey(process.env);
  if (key === null) {
    console.log("RAPatches: skipped, RA_API_KEY is not set");
    return;
  }
  mkdirSync(dir, { recursive: true });
  const deadline = Date.now() + Number(minutesText) * 60_000;
  const scan = readRaScan(dir);
  const github: Record<string, string> = {
    Accept: "application/vnd.github+json",
    "User-Agent": "ether-retro-games-plugin-catalogue",
    ...(process.env.GITHUB_TOKEN ? { Authorization: `Bearer ${process.env.GITHUB_TOKEN}` } : {}),
  };

  const commit = ((await (await fetch(`https://api.github.com/repos/${RAPATCHES_REPO}/commits/main`, { headers: github })).json()) as { sha?: string }).sha;
  if (typeof commit !== "string") throw new Error("RAPatches' head commit could not be read");
  if (commit !== scan.commit) {
    const tree = (await (await fetch(`https://api.github.com/repos/${RAPATCHES_REPO}/git/trees/${commit}?recursive=1`, { headers: github })).json()) as {
      truncated?: boolean;
      tree?: Array<{ path: string; type: string; sha: string }>;
    };
    if (tree.truncated !== false || tree.tree === undefined) throw new Error("RAPatches' tree could not be read whole");
    scan.paths = Object.fromEntries(tree.tree.filter((entry) => entry.type === "blob" && folderOf(entry.path) !== null).map((entry) => [entry.path, entry.sha]));
    scan.commit = commit;
  }

  // RetroAchievements' hashes of each game a ZIP is named for.
  const wanted = new Set<number>();
  for (const path of Object.keys(scan.paths)) {
    const game = gameOfPath(path);
    if (game !== null) wanted.add(game);
  }
  const stale = Date.now() - GAME_FOR_DAYS * 86_400_000;
  let asked = 0;
  for (const game of [...wanted].sort((a, b) => a - b)) {
    if (Date.now() > deadline) break;
    const held = scan.games[String(game)];
    if (held !== undefined && Date.parse(held.at) > stale) continue;
    await new Promise((resolve) => setTimeout(resolve, RA_SPACING_MS));
    const response = await fetch(`${HASHES_URL}?i=${game}&y=${encodeURIComponent(key)}`, { headers: { Accept: "application/json" }, signal: AbortSignal.timeout(60_000) }).catch(() => null);
    if (response === null || !response.ok) {
      console.log(`RAPatches: game ${game}: RetroAchievements answered ${response === null ? "nothing" : `HTTP ${response.status}`}`);
      continue;
    }
    const body = (await response.json()) as { Results?: Array<{ Name?: string; MD5?: string; Labels?: string[]; PatchUrl?: string | null }> };
    scan.games[String(game)] = {
      at: new Date().toISOString(),
      hashes: (body.Results ?? []).map((hash) => ({ name: hash.Name ?? "", md5: (hash.MD5 ?? "").toLowerCase(), labels: hash.Labels ?? [], path: patchPath(hash.PatchUrl) })),
    };
    asked += 1;
    if (asked % 100 === 0) writeRaScan(dir, scan);
  }

  // Each linked ZIP whose bytes are new.
  const linked = new Set<string>();
  for (const entry of Object.values(scan.games)) for (const hash of entry.hashes) if (hash.path !== null && !hash.labels.includes("msu1")) linked.add(hash.path);
  let read = 0;
  for (const [path, blob] of Object.entries(scan.paths)) {
    if (Date.now() > deadline) break;
    if (!linked.has(path) || scan.zips[blob] !== undefined) continue;
    try {
      const response = await fetch(raPatchUrl(commit, path), { signal: AbortSignal.timeout(600_000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      scan.zips[blob] = { members: zipPatches(new Uint8Array(await response.arrayBuffer())) };
    } catch (caught) {
      scan.zips[blob] = { error: caught instanceof Error ? caught.message : String(caught) };
    }
    read += 1;
    if (read % 50 === 0) writeRaScan(dir, scan);
  }
  // A ZIP no longer in the tree is not kept.
  const kept = new Set(Object.values(scan.paths));
  for (const blob of Object.keys(scan.zips)) if (!kept.has(blob)) delete scan.zips[blob];
  writeRaScan(dir, scan);

  const patches = raPatchesFromScan(scan);
  const pending = Object.entries(scan.paths).filter(([path, blob]) => linked.has(path) && scan.zips[blob] === undefined).length;
  console.log(
    `RAPatches at ${commit.slice(0, 12)}: ${asked} games asked, ${read} ZIPs read, ${pending} left; ` +
      Object.entries(patches).map(([slug, list]) => `${slug} ${list.length}`).join(", "),
  );
}

if (import.meta.url === `file://${process.argv[1]}`) await main();
