// Durable blobs: where saves and save states keep their bytes (Ether v0.3.23, ether#856, ADR-0051).
//
// A save is the one kind of data here that must never be lost, and the library cache evicts whatever
// nobody opened lately. KV never evicts but is 50 MiB for everything, so saves and states were capped at
// what fit beside the catalogue's index. Ether's durable namespace is neither: 1 GiB and 10,000 blobs per
// plugin, kept until the plugin deletes them or is uninstalled (`blobcache/durable.go`).
//
// - **An upload arrives staged** on a declared upload route (`uploadPaths`), already hashed by Ether
//   (ether#870), and promoting it links the staged file into the durable namespace without a copy
//   (`cache.put("", name, null, {durable, fromBlob})`). Its bytes never enter the plugin.
// - **A durable ref is content-addressed** (`durable:<sha256>`): identical bytes share one ref and one
//   charge, so a ref is deleted only when no save or state still names it (`intake/kept-bytes.ts`).
// - **A download names the durable ref** in the adapter reply (`blob: {ref}`, ether#882), and Ether
//   streams it from disk with Range support. Its bytes never enter the plugin either.

import type { Host, StagedFile, StagedUpload } from "../host.ts";
import { base64Encode, toBytes, utf8Encode } from "../sources/bytes.ts";
import { grouped, sizeWords } from "../numbers.ts";

/** How much one `cache.read` asks for: Ether's least per-call read (`MinDataReadBytes`, 8 MiB). */
const READ_CHUNK = 8 * 1024 * 1024;

/**
 * The largest save, or state with its thumbnail, the plugin keeps: the most Ether will ever stage for
 * an upload route (`MaxAdapterUploadBytes`, 512 MiB, which the routes declare in `uploadPaths`), less
 * 1 MiB for the multipart framing.
 *
 * Neither end costs the plugin anything: Ether hashes and stages an upload (ether#870) and serves a
 * durable ref from disk (ether#882), so no byte of either crosses the guest. So the plugin never
 * refuses what Ether would accept, and the limit in force is the owner's: Ether's upload limit for
 * the plugin, 64 MiB unless raised (ADR-0056).
 */
export const MAX_KEPT_BYTES = 511 * 1024 * 1024;

/**
 * The largest non-multipart staged body read into the request. Such a body is JSON (a bulk delete, a
 * save as base64), which the old 1 MiB adapter limit always held; a larger one is a raw save, kept
 * staged and never read.
 */
export const MAX_READ_BODY_BYTES = 1024 * 1024;

/** The ref a hosted `cache.put` answers, whichever shape it comes in. */
function refOf(answer: unknown): string {
  if (typeof answer === "string") return answer;
  const object = answer as { blob?: unknown; ref?: unknown } | null;
  const ref = object?.blob ?? object?.ref;
  if (typeof ref !== "string" || ref === "") throw new Error("cache.put answered no ref");
  return ref;
}

/**
 * What a store is given to keep: a staged upload, hashed by Ether, or bytes, hashed here.
 * `staged` wins when both are present.
 */
export interface Keepable {
  bytes?: Uint8Array;
  staged?: StagedFile;
}

/** Where bytes to keep come from. */
export type From = { staged: StagedFile } | { bytes: Uint8Array };

/** A keepable's size, its MD5 (RomM's `content_hash`) and where its bytes come from. */
export function describe(input: Keepable, md5: (bytes: Uint8Array) => string): { size: number; md5: string; from: From } | null {
  if (input.staged !== undefined) return { size: input.staged.size, md5: input.staged.md5, from: { staged: input.staged } };
  if (input.bytes !== undefined) return { size: input.bytes.length, md5: md5(input.bytes), from: { bytes: input.bytes } };
  return null;
}

/** Keep bytes durably: a staged upload promoted by its ref, else the bytes given. Answers `durable:<sha256>`. */
export async function keepDurable(host: Host, name: string, from: From): Promise<string> {
  if ("staged" in from) return refOf(await host.cache.put("", name, null, { durable: true, fromBlob: from.staged.ref }));
  const envelope = { bodyBase64: base64Encode(from.bytes) } as unknown as Uint8Array;
  return refOf(await host.cache.put("", name, envelope, { durable: true }));
}

/**
 * How to answer a `keepDurable` that failed: 507 when Ether's durable quota refused it, else 503.
 *
 * The quota is the owner's: 1 GiB and 10,000 blobs unless raised under the plugin's Limits
 * (`blobcache.DurableDefaultBytes`, `DurableDefaultFiles`; ether#891). One refusal covers both
 * (`ErrQuotaFull` or `ErrTooLarge`; the host fault is `quota_exceeded`), so the message gives both
 * figures as Ether reports them (`cache.usage`). Only the word Ether uses is matched: any other
 * failure is not "full".
 */
export async function durableRefusal(host: Host, caught: unknown, what: "save" | "state"): Promise<{ status: 507 | 503; message: string }> {
  const reason = String((caught as { message?: unknown })?.message ?? caught);
  if (!/quota/i.test(reason)) {
    return { status: 503, message: `Ether's durable storage refused the ${what}: ${reason.slice(0, 160)}` };
  }
  let held = "";
  try {
    const usage = await host.cache.usage({ durable: true });
    held = ` It holds ${sizeWords(usage.bytes)} of ${sizeWords(usage.quotaBytes)} and ${grouped(usage.files)} of ${grouped(usage.quotaFiles)} files, saves and states together.`;
  } catch {
    // The refusal stands without the figures.
  }
  return {
    status: 507,
    message: `Ether's durable storage is full.${held} Delete a save or a state, or raise the durable storage limit under this plugin's Limits in Ether.`,
  };
}

/** Ether's default durable quota (`blobcache.DurableDefaultBytes`), which the plugin's own limits are stated at. */
const DEFAULT_QUOTA_BYTES = 1024 * 1024 * 1024;

/** One kind of upload's share of the durable quota, stated at Ether's default quota. */
export interface Share {
  bytes: number;
  /** How many are kept. */
  count: number;
  /** The most of the owner's file quota that count may reach, so saves always have files left. */
  ofFiles: number;
  /** The most kept whatever the quota: each is a KV key, and the plugin has 10,000 for everything (ADR-0118). */
  most: number;
}

/**
 * A {@link Share} at the quota the owner set (ADR-0114). Bytes keep their proportion of it, up and down.
 * The count grows with the bytes and never falls below its default for them, since small files should
 * not be refused with room to spare. When Ether cannot say what the quota is, it is taken as the default.
 *
 * `held` is the bytes of everything durable, so no kind holds more: a kind whose limit is above it needs
 * no sum of its own records. Infinite when Ether cannot say.
 */
export async function shareNow(host: Host, share: Share): Promise<{ bytes: number; count: number; held: number }> {
  let held = Number.POSITIVE_INFINITY;
  let quotaBytes = DEFAULT_QUOTA_BYTES;
  let quotaFiles = Number.POSITIVE_INFINITY;
  try {
    const usage = await host.cache.usage({ durable: true });
    held = usage.bytes;
    if (usage.quotaBytes > 0) quotaBytes = usage.quotaBytes;
    if (usage.quotaFiles > 0) quotaFiles = usage.quotaFiles;
  } catch {
    // The default stands.
  }
  const times = quotaBytes / DEFAULT_QUOTA_BYTES;
  return {
    bytes: Math.floor(share.bytes * times),
    count: Math.min(Math.floor(share.count * Math.max(1, times)), Math.floor(quotaFiles * share.ofFiles), share.most),
    held,
  };
}

/** Every byte of a blob (durable, staged or cached), read in Ether's per-call chunks. */
export async function readBlob(host: Host, ref: string, size: number): Promise<Uint8Array> {
  const out = new Uint8Array(size);
  let at = 0;
  while (at < size) {
    const chunk = toBytes(await host.cache.read(ref, { offset: at, length: Math.min(READ_CHUNK, size - at) }));
    if (chunk.length === 0) break;
    out.set(chunk, at);
    at += chunk.length;
  }
  if (at !== size) throw new Error(`${ref} held ${at} of ${size} bytes`);
  return out;
}

/** Whether a request's `upload` is Ether's staged-upload metadata. */
export function isStagedUpload(value: unknown): value is StagedUpload {
  if (typeof value !== "object" || value === null) return false;
  const upload = value as StagedUpload;
  return (upload.blob !== undefined && typeof upload.blob.ref === "string") || Array.isArray(upload.files) || (typeof upload.fields === "object" && upload.fields !== null);
}

/**
 * One part of an upload as the routes read it. A text field has its bytes; a staged file has none,
 * only `staged`: its ref, size and Ether's digests, which is all a store needs.
 */
export interface UploadPart {
  name: string;
  fileName: string;
  bytes: Uint8Array;
  /** The staged file, which a store promotes and whose MD5 it records. `bytes` is empty beside it. */
  staged?: StagedFile;
}

/** What a request's staged upload gives the routes: its parts, or a single body. */
export type ReadUpload = { parts: UploadPart[] } | { body: StagedFile; bytes: Uint8Array | null };

/**
 * A staged upload as the routes see it. Multipart files stay staged; a non-multipart body is read
 * only when it is small enough to be JSON (`MAX_READ_BODY_BYTES`).
 */
export async function readUpload(host: Host, upload: StagedUpload): Promise<ReadUpload> {
  if (upload.blob !== undefined) {
    const blob = upload.blob;
    return { body: blob, bytes: blob.size <= MAX_READ_BODY_BYTES ? await readBlob(host, blob.ref, blob.size) : null };
  }
  const parts: UploadPart[] = [];
  for (const [name, values] of Object.entries(upload.fields ?? {})) {
    for (const value of values) parts.push({ name, fileName: "", bytes: utf8Encode(value) });
  }
  for (const file of upload.files ?? []) {
    parts.push({ name: file.field ?? "", fileName: file.filename ?? "", bytes: new Uint8Array(0), staged: file });
  }
  return { parts };
}

/** How many bytes a part holds, staged or not. */
export function partSize(part: { bytes: Uint8Array; staged?: StagedFile }): number {
  return part.staged?.size ?? part.bytes.length;
}
