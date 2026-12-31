// The Marketplace version's side of `members.ts`: gets what Retro Games Sources asks for with the owner's account, on the
// connections its own downloads have, and hands it over from its cache.
//
// A small range is read while Ether waits for the listing, once signed in. The rest is a job's: it has the time to sign in, and Ether gives several connections, or
// a ZIP's member, to a job alone. Ether runs four such jobs of a plugin at a time, and each may be a game's that waits for
// the source plugin, which waits for this: so a waiting game's job does what is asked here as well (`serveMembers`).

import type { Host } from "../host.ts";
import { etherJson, type Response } from "../http.ts";
import { randomHex } from "../intake/record-keys.ts";
import { safeJson } from "../intake/request.ts";
import { LIBRARY_KEY, PLUGIN_ID } from "../library.ts";
import { accountConfigured, sessionHeld, withArchiveAccount } from "../sources/archive-account.ts";
import { BlobStore, intoTemporary } from "../sources/blob.ts";
import { base64Decode, toBytes, utf8Encode } from "../sources/bytes.ts";
import { sha1Hex } from "../sources/sha1.ts";
import { membersRequest, type MembersAnswer, type MembersRequest } from "./members.ts";

const KEY = "members-key:v1";
const ASKED = "members:v1:";
const JOB = "/ether/job/members";
const RETRY_MS = 250;
/** The most of a range read while the listing waits, which Ether gives ten seconds. */
const SMALL_BYTES = 1024 * 1024;
const SMALL_MS = 6_000;
const PAGE_MS = 120_000;
/** What was got is asked for within seconds; after this long it is deleted. */
const KEPT_MS = 10 * 60_000;
/** Longer than any one download takes: its job was stopped. */
const STOPPED_MS = 30 * 60_000;

/** One request: waiting, being got since `at`, or got (`answer`, and `ref` for bytes). */
interface Asked {
  id: string;
  at: number;
  state: "waits" | "runs" | "done";
  ref?: string;
  answer?: MembersAnswer;
}

const keyOf = (id: string): string => `${ASKED}${sha1Hex(utf8Encode(id))}`;
const askedAt = async (host: Host, key: string): Promise<Asked | null> => safeJson((await host.kv.get(key)) ?? "null") as Asked | null;

/** The key Retro Games Sources signs its requests with; null without an account to get anything with. */
export async function membersKey(host: Host): Promise<string | null> {
  if (!(await accountConfigured(host).catch(() => false))) return null;
  const held = await host.kv.get(KEY);
  if (held) return held;
  const made = sha1Hex(utf8Encode(randomHex(PLUGIN_ID) + randomHex(PLUGIN_ID)));
  await host.kv.put(KEY, made);
  return made;
}

/** The length of `<from>-<to>` or `-<last>`. */
function lengthOf(range: string): number {
  const [from = "", to = ""] = range.split("-");
  return from === "" ? Number(to) : to === "" ? Number.POSITIVE_INFINITY : Number(to) - Number(from) + 1;
}

const reasonOf = (caught: unknown): string => String((caught as { message?: unknown } | null)?.message ?? caught);

async function got(host: Host, request: MembersRequest, timeoutMs?: number): Promise<{ ref?: string; answer: MembersAnswer }> {
  const { url } = request;
  if (request.get === "sum") {
    const { sha1, size, pending } = await withArchiveAccount(host, url, async (headers) => await host.http.hash({ url, algo: "sha1", headers }));
    if (pending === true || !sha1) throw new Error("no checksum yet");
    return { answer: { sha1, size } };
  }
  if (request.get === "file") {
    const { blob, size } = await new BlobStore(host, LIBRARY_KEY).fetch(url, "members", { temporary: true, ...(request.member === undefined ? {} : { member: request.member }) });
    return { ref: blob, answer: { size } };
  }
  const range: Record<string, string> = request.get === "range" ? { Range: `bytes=${request.range}` } : { Accept: "text/html" };
  const response = await withArchiveAccount(
    host, url,
    async (auth) => await host.http.fetch({ method: "GET", url, headers: { ...auth, ...range }, timeoutMs: timeoutMs ?? PAGE_MS }),
    ({ status }) => (status === 401 || status === 403 ? status : null),
  );
  if (response.status !== (request.get === "range" ? 206 : 200)) throw new Error(`HTTP ${response.status}`);
  const bytes = response.bodyBase64 ? base64Decode(response.bodyBase64) : utf8Encode(response.body);
  const where = Object.entries(response.headers ?? {}).find(([name]) => name.toLowerCase() === "content-range")?.[1] ?? "";
  const total = Number(/\/(\d+)\s*$/.exec(where)?.[1] ?? Number.NaN);
  const ref = await intoTemporary(async (libraryKey) => await new BlobStore(host, libraryKey).putTemporary("members", bytes));
  return { ref, answer: { size: bytes.length, ...(Number.isFinite(total) ? { total } : {}) } };
}

/** Get one request and keep what came of it, unless another call is at it. */
async function serve(host: Host, key: string, asked: Asked, request: MembersRequest): Promise<void> {
  await host.kv.put(key, JSON.stringify({ ...asked, at: Date.now(), state: "runs" } satisfies Asked));
  const outcome = await got(host, request).catch((caught: unknown) => ({ answer: { failed: reasonOf(caught).slice(0, 300) } }));
  if ("failed" in outcome.answer) console.log(`[members] ${request.url}: ${outcome.answer.failed}`);
  await host.kv.put(key, JSON.stringify({ id: asked.id, at: Date.now(), state: "done", ...outcome } satisfies Asked));
}

/** Get what Retro Games Sources waits for, if anything, and delete what it was given a while ago. */
export async function serveMembers(host: Host, only?: string): Promise<void> {
  const secret = await membersKey(host);
  for (const key of await host.kv.list(ASKED)) {
    const asked = await askedAt(host, key);
    if (asked === null) continue;
    const age = Date.now() - asked.at;
    if (age > (asked.state === "runs" ? STOPPED_MS : KEPT_MS)) {
      await host.kv.delete(key);
      if (asked.ref !== undefined) await new BlobStore(host, LIBRARY_KEY).discard([asked.ref], "a file handed to the source plugin");
    } else if (asked.state === "waits" && (only === undefined || asked.id === only)) {
      const request = secret === null ? null : membersRequest(secret, asked.id);
      if (request === null) await host.kv.delete(key);
      else await serve(host, key, asked, request);
    }
  }
}

async function held(host: Host, ref: string): Promise<boolean> {
  try {
    return toBytes(await host.cache.read(ref, { offset: 0, length: 1 })).length > 0;
  } catch {
    return false;
  }
}

async function listing(host: Host, id: string): Promise<object | null> {
  const secret = await membersKey(host);
  const request = secret === null ? null : membersRequest(secret, id);
  if (request === null) return null;
  const key = keyOf(id);
  let asked = await askedAt(host, key);
  if (asked?.state === "runs" && Date.now() - asked.at > STOPPED_MS) asked = null;
  if (asked?.state === "done" && (Date.now() - asked.at > KEPT_MS || (asked.ref !== undefined && !(await held(host, asked.ref))))) asked = null;
  if (asked === null && request.get === "range" && lengthOf(request.range) <= SMALL_BYTES && (await sessionHeld(host))) {
    // What fails here is tried once more by the job.
    const read = await got(host, request, SMALL_MS).catch(() => null);
    if (read !== null) {
      asked = { id, at: Date.now(), state: "done", ...read };
      await host.kv.put(key, JSON.stringify(asked));
    }
  }
  if (asked === null) await host.kv.put(key, JSON.stringify({ id, at: Date.now(), state: "waits" } satisfies Asked));
  if (asked?.state !== "done") return { pending: true, retryInMs: RETRY_MS, job: JOB, label: "Getting a file for Retro Games Sources" };
  // Told once: the next ask tries again.
  if (asked.ref === undefined) await host.kv.delete(key);
  return { files: [{ path: JSON.stringify(asked.answer ?? {}), size: asked.answer?.size ?? 0 }] };
}

/** The Marketplace version's answer to the calls Ether makes of a source plugin; null for any other route. */
export async function membersRoute(host: Host, route: string, body: string): Promise<Response | null> {
  const gone = { ...etherJson({ error: { code: "not_offered", message: "This file is not offered" } }), status: 404 };
  // It finds no games for other plugins.
  if (route === "/ether/search") return etherJson({ streams: [] });
  if (route.startsWith("/ether/files/")) {
    const answer = await listing(host, decodeURIComponent(route.slice(13)));
    return answer === null ? gone : etherJson(answer);
  }
  if (route.startsWith("/ether/open/")) {
    const id = decodeURIComponent(route.slice(12));
    const secret = await membersKey(host);
    const asked = secret === null || membersRequest(secret, id) === null ? null : await askedAt(host, keyOf(id));
    return asked?.ref === undefined ? gone : etherJson({ blobRef: asked.ref });
  }
  if (route === JOB) {
    await serveMembers(host, (safeJson(body) as { release?: string } | null)?.release);
    return etherJson({ done: true, progress: "Done." });
  }
  return null;
}
