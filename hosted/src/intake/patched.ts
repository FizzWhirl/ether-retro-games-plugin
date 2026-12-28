// A RetroAchievements or Romhacking.net hack or translation made at play: its base fetched as any game's
// file is, the patch from RAPatches or read by range from archive.org's Romhacking.net ZIP, the result
// checked against the patch's own footer or the scan's checksums and kept as a verified file (ADR-0101,
// `sources/rapatches.ts`; ADR-0105, `sources/romhacking.ts`).
//
// **Within the guest's limits.** The base is read from the cache a read ceiling at a time
// (`readBytes`, at least 8 MiB), the patch applied by native copies (`sources/patch.ts`), and the
// result handed to the cache in one `cache.put`, which the guest must encode as base64: about 1 MB/s
// in a live instance, so a 32 MiB GBA hack is a half-minute's work in a job whose call has the owner's
// deadline (12 h by default). Ether, not the guest, hashes the result (`cache.stat`): its CRC-32 and
// size must be the footer's, which the catalogue lists as the game's file.

import type { Host } from "../host.ts";
import { LIBRARY_KEY } from "../library.ts";
import { BlobStore, readCeiling } from "../sources/blob.ts";
import { toBytes } from "../sources/bytes.ts";
import { INGEST_FORMAT } from "../sources/ingest.ts";
import { applyPatch } from "../sources/patch.ts";
import { prebuiltBase } from "../sources/prebuilt.ts";
import { rangedKnownMember } from "../sources/ranged-zip.ts";
import { RA_PATCH_PLATFORMS, patchedKey, prebuiltRaPatches, raPatchUrl, type RaPatchFile, type RaPatchRecipe } from "../sources/rapatches.ts";
import { RHDN_PLATFORMS, fromPatchForm, isRomhackingName, prebuiltRomhacking, rhdnUrl, toPatchForm, type RhdnFile, type RhdnRecipe } from "../sources/romhacking.ts";
import { checkVerified, proofKey, rememberVerified, type Part } from "./resolve.ts";

/** What the job says it did, as `prepareFile` answers. */
export interface PatchedNote {
  note: string;
  found: boolean;
}

/** Where a job reads the platform's recipes: the built catalogue, unless a test hands its own. */
export type RecipeSource = (host: Host, slug: string) => Promise<RaPatchFile | null>;

const fromCatalogue: RecipeSource = (host, slug) => prebuiltRaPatches(host, prebuiltBase(INGEST_FORMAT), INGEST_FORMAT, slug);

/** Where a job reads the platform's Romhacking.net recipes: the built catalogue, unless a test hands its own. */
export type RhdnRecipeSource = (host: Host, slug: string) => Promise<RhdnFile | null>;

const rhdnFromCatalogue: RhdnRecipeSource = (host, slug) => prebuiltRomhacking(host, prebuiltBase(INGEST_FORMAT), INGEST_FORMAT, slug);

/**
 * Whether a part may be a patched game: a hack or translation with a CRC-32 and size, on a platform with
 * patches, and either no SHA-1 of its own (RetroAchievements') or named as Romhacking.net's are.
 */
export function mayBePatched(platformSlug: string, part: { rom?: string; sha1: string; crc32: string; size: number | null; kind?: string }): boolean {
  if (part.crc32 === "" || part.size === null || !(part.size > 0) || (part.kind !== "hack" && part.kind !== "translation")) return false;
  if (RA_PATCH_PLATFORMS[platformSlug] !== undefined && part.sha1 === "") return true;
  return RHDN_PLATFORMS.includes(platformSlug) && part.sha1 !== "" && isRomhackingName(part.rom ?? "");
}

/**
 * Make the part by patching its base, when the catalogue says how; null when it does not (the job then
 * looks for the file as for any other). `prepareBase` fetches and verifies the base as the job fetches
 * any file, and must leave it remembered as verified by its SHA-1.
 */
export async function preparePatched(
  host: Host,
  part: Part,
  platformSlug: string,
  prepareBase: (base: Part, title: string) => Promise<PatchedNote>,
  recipes: RecipeSource = fromCatalogue,
  rhdnRecipes: RhdnRecipeSource = rhdnFromCatalogue,
): Promise<PatchedNote | null> {
  if (!mayBePatched(platformSlug, part)) return null;
  if (part.sha1 !== "") return await prepareRhdn(host, part, platformSlug, prepareBase, rhdnRecipes);
  let file: RaPatchFile | null;
  try {
    file = await recipes(host, platformSlug);
  } catch (caught) {
    return { note: `${part.rom}: how to patch it could not be read (${caught instanceof Error ? caught.message : String(caught)})`, found: false };
  }
  const key = patchedKey(part.crc32, part.size!);
  const recipe = file?.patches.find((entry) => patchedKey(entry.crc32, entry.size) === key);
  if (file === null || recipe === undefined) return null;
  try {
    return await make(host, part, file.commit, recipe, prepareBase);
  } catch (caught) {
    return { note: `${part.rom}: not patched (${caught instanceof Error ? caught.message : String(caught)})`, found: false };
  }
}

async function prepareRhdn(
  host: Host,
  part: Part,
  platformSlug: string,
  prepareBase: (base: Part, title: string) => Promise<PatchedNote>,
  rhdnRecipes: RhdnRecipeSource,
): Promise<PatchedNote | null> {
  let file: RhdnFile | null;
  try {
    file = await rhdnRecipes(host, platformSlug);
  } catch (caught) {
    return { note: `${part.rom}: how to patch it could not be read (${caught instanceof Error ? caught.message : String(caught)})`, found: false };
  }
  const recipe = file?.patches.find((entry) => entry.sha1 === part.sha1.toLowerCase());
  if (file === null || recipe === undefined) return null;
  try {
    return await makeRhdn(host, part, file.zip, recipe, prepareBase);
  } catch (caught) {
    return { note: `${part.rom}: not patched (${caught instanceof Error ? caught.message : String(caught)})`, found: false };
  }
}

/** The base's verified blob: the one already kept, or fetched as the job fetches any file. */
async function baseBlob(
  host: Host,
  part: Part,
  base: RhdnRecipe["base"],
  prepareBase: (base: Part, title: string) => Promise<PatchedNote>,
): Promise<{ blob: string; size: number } | PatchedNote> {
  // A base of a kind keeps it: a hack of a hack has another patched file for its base, which the job makes so.
  const basePart: Part = { rom: base.rom, sha1: base.sha1, crc32: base.crc32, size: base.size, ...(base.kind === undefined ? {} : { kind: base.kind }) };
  let kept = (await checkVerified(host, base.sha1)).blob;
  if (kept === null) {
    const fetched = await prepareBase(basePart, base.title);
    kept = (await checkVerified(host, base.sha1)).blob;
    if (kept === null) return { note: `${part.rom}: its base ${base.rom} could not be had (${fetched.note})`, found: false };
  }
  if (kept.size !== base.size) return { note: `${part.rom}: its base is ${kept.size} bytes, not ${base.size}`, found: false };
  return kept;
}

/**
 * A Romhacking.net file: the patch archive read by range where the scan found it in the big ZIP (the
 * install's archive.org account signs the request), opened by the host, the patch taken out; the base
 * put in the patch's form, patched, put back; kept when Ether's CRC-32 and SHA-1 of it are the scan's.
 */
async function makeRhdn(host: Host, part: Part, zip: string, recipe: RhdnRecipe, prepareBase: (base: Part, title: string) => Promise<PatchedNote>): Promise<PatchedNote> {
  const started = Date.now();
  const base = await baseBlob(host, part, recipe.base, prepareBase);
  if ("note" in base) return base;

  const blobs = new BlobStore(host, LIBRARY_KEY);
  const url = rhdnUrl(zip);
  const archive = await rangedKnownMember(host, blobs, url, recipe.entry, `rhdn-${recipe.entry.name.slice(recipe.entry.name.lastIndexOf("/") + 1)}`);
  let patch: Uint8Array;
  try {
    const opened = await blobs.reopen(archive.blob, archive.size, url);
    const member = opened.members.find((entry) => entry.name === recipe.member);
    if (member === undefined) return { note: `${part.rom}: ${recipe.entry.name} holds no ${recipe.member}`, found: false };
    patch = await blobs.readMember(archive.blob, member);
  } finally {
    await blobs.discard([archive.blob], "a Romhacking.net patch archive read once");
  }

  const whole = await readWhole(host, base.blob, base.size);
  const source = toPatchForm(whole, recipe);
  const target = fromPatchForm(applyPatch(source, patch), recipe, whole);
  if (target.length !== part.size) return { note: `${part.rom}: the patch made ${target.length} bytes, not ${part.size}`, found: false };
  const ref = await blobs.put(part.rom, target);
  const got = await digestsOf(host, ref);
  if (got.crc32 !== recipe.crc32 || got.sha1 !== recipe.sha1) {
    await blobs.discard([ref], "a patched file that is not the catalogue's");
    return { note: `${part.rom}: patched, but its CRC-32 is ${got.crc32} and its SHA-1 ${got.sha1}, not the scan's`, found: false };
  }
  await rememberVerified(host.kv, proofKey(part), { blob: ref, size: target.length, at: new Date().toISOString(), from: "Patched copy" });
  return { note: `${part.rom}: patched from ${recipe.base.rom} with Romhacking.net's ${recipe.member}, checksums matched, in ${Date.now() - started} ms`, found: true };
}

async function make(
  host: Host,
  part: Part,
  commit: string,
  recipe: RaPatchRecipe,
  prepareBase: (base: Part, title: string) => Promise<PatchedNote>,
): Promise<PatchedNote> {
  const started = Date.now();
  const base = await baseBlob(host, part, recipe.base, prepareBase);
  if ("note" in base) return base;

  const blobs = new BlobStore(host, LIBRARY_KEY);
  const zip = await blobs.archive(raPatchUrl(commit, recipe.path), `rapatch-${recipe.member}.zip`);
  let patch: Uint8Array;
  try {
    const member = zip.members.find((entry) => entry.name === recipe.member);
    if (member === undefined) return { note: `${part.rom}: ${recipe.path} holds no ${recipe.member}`, found: false };
    patch = await blobs.readMember(zip.blob, member);
  } finally {
    await blobs.discard([zip.blob], "a RetroAchievements patch read once");
  }

  const source = await readWhole(host, base.blob, base.size);
  const target = applyPatch(source, patch);
  if (target.length !== part.size) return { note: `${part.rom}: the patch made ${target.length} bytes, not ${part.size}`, found: false };
  const ref = await blobs.put(part.rom, target);
  const got = await digestsOf(host, ref);
  if (got.crc32 !== part.crc32.toLowerCase()) {
    await blobs.discard([ref], "a patched file that is not the catalogue's");
    return { note: `${part.rom}: patched, but its CRC-32 is ${got.crc32}, not ${part.crc32}`, found: false };
  }
  await rememberVerified(host.kv, proofKey(part), { blob: ref, size: target.length, at: new Date().toISOString(), from: "Patched copy" });
  return { note: `${part.rom}: patched from ${recipe.base.rom} with RetroAchievements' ${recipe.member}, CRC-32 matched, in ${Date.now() - started} ms`, found: true };
}

/** A cached blob whole, a read ceiling at a time. */
async function readWhole(host: Host, ref: string, size: number): Promise<Uint8Array> {
  const out = new Uint8Array(size);
  const chunk = await readCeiling(host);
  for (let offset = 0; offset < size; ) {
    const piece = toBytes(await host.cache.read(ref, { offset, length: Math.min(chunk, size - offset) }));
    if (piece.length === 0) throw new Error(`the base ended at ${offset} of ${size} bytes`);
    out.set(piece, offset);
    offset += piece.length;
  }
  return out;
}

/** The result's CRC-32 and SHA-1, hashed by Ether. */
async function digestsOf(host: Host, ref: string): Promise<{ crc32: string; sha1: string }> {
  const stat = await host.cache.stat(ref);
  return { crc32: stat.crc32.toLowerCase(), sha1: stat.sha1.toLowerCase() };
}
