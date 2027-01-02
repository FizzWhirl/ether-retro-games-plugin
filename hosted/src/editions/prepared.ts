// The files the library cannot get by itself (ADR-0128): a patched game, a licence, one that no place turned out to
// hold. A lazy release stands for the file. While nothing is held for it, its listing is Ether's *pending* reply,
// naming the job that gets the file as the full plugin's own job does (`prepareItemStep`).

import type { Host } from "../host.ts";
import { NO_SOURCE_MS } from "../intake/no-source.ts";
import { withoutIndexers, type Ask } from "../intake/offered.ts";
import { providerOptions } from "../intake/provider-options.ts";
import { safeJson } from "../intake/request.ts";
import { checkVerified, proofKey } from "../intake/resolve.ts";
import { NoPayStationProvider } from "../providers/nopaystation.ts";
import { loadProviders } from "../providers/registry.ts";
import type { Context } from "../romm/routes.ts";
import { withJobLimits } from "../routes/jobs.ts";
import { prepareItemStep } from "../routes/kinds.ts";
import { accountConfigured } from "../sources/archive-account.ts";
import { baseOf, extensionOf } from "../sources/names.ts";
import { mayPass, nextWait, type RetryWait } from "../sources/retry-wait.ts";
import { placeOf } from "../sources/source-label.ts";
import { checkTrusted, type TrustedCopy } from "../sources/trusted.ts";
import { withOrigin } from "./stock.ts";

export const PREPARE_JOB = "/ether/job/prepare-release";
/** How soon Ether may ask for the listing again. */
const RETRY_MS = 1_500;
/** What came of a file's job when it left none to hand over, by platform and checksum. */
export const OUTCOMES = "prepared:v1:";
/** An address found for a file is looked up again after this long. */
const COPY_MS = 24 * 60 * 60_000;

/** A file at an address, under the name Ether lists. */
export interface Copy {
  path: string;
  url: string;
  size?: number;
}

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
