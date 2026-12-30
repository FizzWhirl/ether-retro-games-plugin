// The source plugin's copies that open nowhere as they are (ADR-0128): a file inside a large archive, a patched
// game, a licence. A lazy release stands for the file. While nothing is held for it, its listing is Ether's
// *pending* reply, naming the job that gets the file as the full plugin's own job does (`prepareItemStep`).

import type { Host } from "../host.ts";
import { NO_SOURCE_MS } from "../intake/no-source.ts";
import { looseCopies, withoutIndexers, type Ask, type Copy } from "../intake/offered.ts";
import { providerOptions } from "../intake/provider-options.ts";
import { safeJson } from "../intake/request.ts";
import { checkVerified, proofKey, rememberVerified, romMime } from "../intake/resolve.ts";
import { LIBRARY_KEY } from "../library.ts";
import { NoPayStationProvider } from "../providers/nopaystation.ts";
import { loadProviders } from "../providers/registry.ts";
import type { Context } from "../romm/routes.ts";
import { withJobLimits } from "../routes/jobs.ts";
import { prepareItemStep } from "../routes/kinds.ts";
import { accountConfigured } from "../sources/archive-account.ts";
import { BlobStore } from "../sources/blob.ts";
import { utf8Encode } from "../sources/bytes.ts";
import { baseOf, extensionOf } from "../sources/names.ts";
import { mayPass, nextWait, type RetryWait } from "../sources/retry-wait.ts";
import { placeOf } from "../sources/source-label.ts";
import { noteRefusal } from "../sources/restricted.ts";
import { sha1Hex } from "../sources/sha1.ts";
import { checkTrusted, type TrustedCopy } from "../sources/trusted.ts";
import { acquire } from "../sources/verify.ts";
import { NOT_HAD, withOrigin } from "./stock.ts";

/** A set's file the library asked for, as this plugin downloaded it: `stock-copy:v1:<SHA-1 of its release id>`. */
export const COPIES = "stock-copy:v1:";
/** The library has copied it by then. */
const COPY_HELD_MS = 24 * 60 * 60_000;

/** Held (`blob`), or not to be had `until` then because of `why`. */
interface HeldCopy extends RetryWait {
  blob?: string;
  size?: number;
  why?: string;
}

const copyKey = (id: string): string => `${COPIES}${sha1Hex(utf8Encode(id))}`;

export async function heldCopy(host: Host, id: string): Promise<HeldCopy | null> {
  const kept = safeJson((await host.kv.get(copyKey(id))) ?? "null") as HeldCopy | null;
  if (kept === null || Date.now() >= kept.until) return null;
  if (kept.blob === undefined) return kept;
  try {
    await host.cache.read(kept.blob, { offset: 0, length: 1 });
    return kept;
  } catch {
    // The cache has dropped the file since.
    return null;
  }
}

/** What `/ether/files` answers for a set's file: it once it is here, why it can't be had, or *pending* with the job. */
export async function copyFiles(host: Host, id: string, copy: Copy): Promise<object> {
  const held = await heldCopy(host, id);
  if (held === null) return { pending: true, retryInMs: RETRY_MS, job: PREPARE_JOB, label: `Getting ${copy.path}`.slice(0, 120) };
  return { files: [held.blob === undefined ? { path: `${NOT_HAD}${held.why ?? ""}` } : { path: copy.path, size: held.size }] };
}

/** The job's step for a set's file: the whole download, as the full plugin's own job makes it. */
export async function copyStep(host: Host, id: string, copy: Copy): Promise<object> {
  try {
    const { blob, size } = await new BlobStore(host, LIBRARY_KEY).fetch(copy.url, copy.path);
    await host.kv.put(copyKey(id), JSON.stringify({ tries: 0, until: Date.now() + COPY_HELD_MS, blob, size } satisfies HeldCopy));
    return { done: true, progress: "Ready." };
  } catch (caught) {
    const why = (caught instanceof Error ? caught.message : String((caught as { message?: unknown })?.message ?? caught)).slice(0, 200);
    await noteRefusal(host.kv, copy.url, caught);
    // The library waits as long as its own rules say, then asks again: only the asking under way is answered by this.
    await host.kv.put(copyKey(id), JSON.stringify({ tries: 1, until: Date.now() + FAILED_MS, why } satisfies HeldCopy));
    return { done: true, progress: `${copy.path}: ${why}` };
  }
}

/** Delete the files the library has copied, and forget them. */
export async function dropCopies(host: Host): Promise<void> {
  const blobs = new BlobStore(host, LIBRARY_KEY);
  for (const key of await host.kv.list(COPIES)) {
    const kept = safeJson((await host.kv.get(key)) ?? "null") as HeldCopy | null;
    if (kept !== null && Date.now() < kept.until) continue;
    // The instance that downloaded a file does not delete it (`noteKept`): the record stays for one that may, a day at most.
    const gone = kept?.blob === undefined || (await blobs.discard([kept.blob], "file the library has copied", [key])).length > 0;
    if (gone || Date.now() > kept!.until + COPY_HELD_MS) await host.kv.delete(key);
  }
}

export const PREPARE_JOB = "/ether/job/prepare-release";
/** How soon Ether may ask for the listing again. */
const RETRY_MS = 1_500;
/** How long a failed download answers for: longer than the library takes to ask again. */
const FAILED_MS = 30_000;
/** What came of a file's job when it left none to hand over, by platform and checksum. */
export const OUTCOMES = "prepared:v1:";
/** An address found for a file is looked up again after this long. */
const COPY_MS = 24 * 60 * 60_000;

/** A file's job found where it is (`copy`), or found nothing, which stands `until` or until an account is `signedIn`. */
interface Outcome extends RetryWait {
  copy?: Copy;
  signedIn: boolean;
}

const outcomeKey = ({ platform, part }: Ask): string => `${OUTCOMES}${platform}:${proofKey(part)}`;

async function outcomeOf(host: Host, ask: Ask): Promise<Outcome | null> {
  return safeJson((await host.kv.get(outcomeKey(ask))) ?? "null") as Outcome | null;
}

/** The file as this plugin holds it, or null. */
export async function heldFile(host: Host, { part }: Ask): Promise<{ blob: string; size: number; from?: string } | null> {
  return proofKey(part) === "" ? null : (await checkVerified(host, proofKey(part))).blob;
}

/** A trusted set's copy of the file, matched by name and in the file's own format; not where only the file itself will do. */
async function namedFile(host: Host, { part, set = [] }: Ask): Promise<TrustedCopy | null> {
  const copy = set.length > 1 ? null : await checkTrusted(host, part.sha1);
  return copy !== null && extensionOf(copy.name) === extensionOf(part.rom) ? copy : null;
}

const originOfCopy = (from: string | undefined): string => (from === undefined ? "Internet Archive" : (placeOf(from) ?? (/minerva/i.test(from) ? "Minerva" : "Internet Archive")));

/** What `/ether/files` answers for the release: the file, none when it was not to be had lately, or *pending* with the job. */
export async function preparedFiles(host: Host, ask: Ask): Promise<object> {
  const held = await heldFile(host, ask);
  if (held !== null) return { files: [{ path: withOrigin(originOfCopy(held.from), baseOf(ask.part.rom)), size: held.size }] };
  const copy = await namedFile(host, ask);
  if (copy !== null) return { files: [{ path: withOrigin("Internet Archive", copy.name, true), size: copy.size }] };
  const outcome = await outcomeOf(host, ask);
  if (outcome !== null && Date.now() < outcome.until && outcome.signedIn === (await accountConfigured(host))) return { files: outcome.copy === undefined ? [] : [outcome.copy].map(({ path, url, size }) => ({ path: withOrigin(originOfCopy(url), path), ...(size === undefined ? {} : { size }) })) };
  return { pending: true, retryInMs: RETRY_MS, job: PREPARE_JOB, label: `Getting ${ask.part.rom}`.slice(0, 120) };
}

/** The file for `/ether/open`: held here, or at an address its job found. */
export async function preparedCopy(host: Host, ask: Ask): Promise<{ blob: string } | Copy | null> {
  return (await heldFile(host, ask)) ?? (await namedFile(host, ask)) ?? (await outcomeOf(host, ask))?.copy ?? null;
}

/** Sony's address of a PlayStation Store package, which is copied from there and not kept here as well. */
async function soldAt(host: Host, { platform, title, part }: Ask): Promise<Copy | null> {
  const store = loadProviders(host, await providerOptions(host)).providers.find((each): each is NoPayStationProvider => each instanceof NoPayStationProvider);
  if (store?.covers(platform) !== true) return null;
  const [found] = await store.candidates(title, part.rom);
  return found === undefined ? null : { path: baseOf(part.rom), url: found.url, ...(found.size === null ? {} : { size: found.size }) };
}

/** One call of the job for `ask`, as the object Ether reads. */
export async function prepareStep(ctx: Context, ask: Ask, continuation: unknown): Promise<object> {
  const { host } = ctx;
  const { platform, title, part, set = [part.rom] } = ask;
  const key = outcomeKey(ask);
  const signedIn = await accountConfigured(host);
  const sold = await soldAt(host, ask);
  if (sold !== null) {
    await host.kv.put(key, JSON.stringify({ tries: 0, until: Date.now() + COPY_MS, copy: sold, signedIn } satisfies Outcome));
    return { done: true, progress: "Found." };
  }
  // A copy that is the file itself is copied whole, however long archive.org takes over it.
  const whole = continuation === undefined ? (await looseCopies(host, ask))[0] : undefined;
  if (whole !== undefined) {
    const got = await acquire(new BlobStore(host, LIBRARY_KEY), { sha1: part.sha1, crc32: part.crc32, size: part.size, alt: part.alt ?? [] }, whole.url, { name: baseOf(part.rom), mime: romMime(part.rom) });
    if (got.ok) {
      await rememberVerified(host.kv, proofKey(part), { blob: got.digests.blob, size: got.digests.size, at: new Date().toISOString(), from: whole.url });
      return { done: true, progress: "Ready." };
    }
  }
  // The part asked for, then the names of the game's others. A `zipName` marks it as one that has to be downloaded
  // whole: a file only matched by a published checksum would leave nothing to hand over.
  const parts = [part, ...set.filter((rom) => rom !== part.rom).map((rom) => ({ rom }))];
  const body = JSON.stringify({ item: { id: "", title, hints: { platformSlug: platform, zipName: title || part.rom, parts } }, partIndex: 0, ...(continuation === undefined ? {} : { continuation }) });
  // The library that asks has searched the owner's indexers itself.
  const reply = safeJson(withJobLimits(await prepareItemStep({ ...ctx, host: withoutIndexers(host), body })).body) as { done?: boolean; progress?: string };
  if (reply.done !== true) return reply;
  if ((await heldFile(host, ask)) !== null || (await namedFile(host, ask)) !== null) {
    await host.kv.delete(key);
    return reply;
  }
  const now = Date.now();
  const wait = mayPass(reply.progress ?? "") ? nextWait(await outcomeOf(host, ask), now, NO_SOURCE_MS) : { tries: 0, until: now + NO_SOURCE_MS };
  await host.kv.put(key, JSON.stringify({ ...wait, signedIn } satisfies Outcome));
  console.log(`[prepare] ${platform} ${part.rom}: ${reply.progress ?? ""}`);
  return reply;
}
