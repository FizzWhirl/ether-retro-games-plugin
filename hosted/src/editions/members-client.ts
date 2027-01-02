// Retro Games Sources' side of `members.ts`: a host whose requests for the Internet Archive's items for members go
// through the Marketplace version. All that reads such an item works as in the full plugin and knows nothing of it.

import { spinWait, type FetchCacheRequest, type FetchCacheResult, type Host, type HostFetchRequest, type HostFetchResponse, type HostHashRequest, type HostHashResponse } from "../host.ts";
import { releaseFiles } from "../intake/source-plugins.ts";
import { safeJson } from "../intake/request.ts";
import { PLUGIN_ID } from "../library.ts";
import { refusalInError } from "../sources/archive-account.ts";
import { intoTemporary } from "../sources/blob.ts";
import { base64Encode, toBytes, utf8Decode } from "../sources/bytes.ts";
import { identifierOf, noteRestriction, restrictedItems } from "../sources/restricted.ts";
import { membersId, type MembersAnswer, type MembersRequest } from "./members.ts";

/** The library's plugin, whose id this one's is made from. */
const LIBRARY = PLUGIN_ID.replace(/-sources$/, "");
/** The first wait for a file the library is getting, and the longest: a small one is there in a second, and an ask takes 5 ms. */
const WAIT_MS = 200;
const MAX_WAIT_MS = 1_000;
/** The longest a page or a range is waited for, and a whole file. */
const READ_MS = 150_000;
const FILE_MS = 45 * 60_000;
/** This many times the library may fail to answer. */
const UNANSWERED = 3;
/** Left of a call's time to do something with what came. */
const MARGIN_MS = 1_500;

/** The request as headers name a range, or a page. */
function readOf({ url, headers = {} }: HostFetchRequest): MembersRequest {
  const range = Object.entries(headers).find(([name]) => name.toLowerCase() === "range")?.[1];
  return range === undefined ? { get: "page", url } : { get: "range", url, range: range.replace(/^bytes=/, "") };
}

/** `host`, with the library's `key` for the items only members may read; `deadlineAt` is the call's. */
export function withMembersItems(host: Host, key: () => Promise<string | null>, deadlineAt: number): Host {
  const { http } = host;

  const ask = async (request: MembersRequest, waitMs: number): Promise<{ release: { plugin: string; id: string }; file: string; answer: MembersAnswer }> => {
    const secret = await key();
    const id = secret === null ? null : membersId(secret, request);
    if (id === null) throw new Error(`${request.url} is for members of the Internet Archive, and Retro Games cannot be asked for it`);
    const release = { plugin: LIBRARY, id };
    const until = Math.min(Date.now() + waitMs, deadlineAt - MARGIN_MS);
    let unanswered = 0;
    for (let wait = WAIT_MS; ; wait = Math.min(MAX_WAIT_MS, wait * 1.15)) {
      const files = await releaseFiles(host, { pluginRelease: release }).catch((caught: unknown) => {
        // Ether gives an answer ten seconds, which a busy computer may not meet once.
        if (++unanswered >= UNANSWERED) throw caught;
        return "preparing" as const;
      });
      if (files !== "preparing") {
        const [{ path = "" } = {}] = files as Array<{ path?: string }>;
        const answer = safeJson(path) as MembersAnswer | null;
        if (answer === null) throw new Error(`Retro Games did not get ${request.url}`);
        if (answer.failed !== undefined) throw new Error(answer.failed);
        return { release, file: path, answer };
      }
      if (Date.now() + wait > until) throw new Error(`timed out waiting for Retro Games to get ${request.url}`);
      spinWait(wait);
    }
  };

  const save = async (request: MembersRequest, waitMs: number, libraryKey: string, name: string): Promise<{ result: FetchCacheResult; answer: MembersAnswer }> => {
    const { release, file, answer } = await ask(request, waitMs);
    const timeoutMs = Math.max(1_000, Math.min(waitMs, deadlineAt - Date.now()));
    const result = await host.http.fetchToCache({ release, file, libraryKey, name, timeoutMs } as unknown as FetchCacheRequest);
    if (result.size !== answer.size) throw new Error(`Retro Games handed over ${result.size} bytes of ${request.url}, not ${answer.size}`);
    return { result, answer };
  };

  const read = async (request: HostFetchRequest): Promise<HostFetchResponse> => {
    const wanted = readOf(request);
    try {
      // Left to the cache to delete: Ether deletes by the bytes, which a kept file may share.
      const { result, answer } = await intoTemporary(async (libraryKey) => await save(wanted, READ_MS, libraryKey, "members"));
      const bytes = toBytes(await host.cache.open(result.blob));
      if (wanted.get !== "range") return { status: 200, headers: {}, body: utf8Decode(bytes) };
      return { status: 206, headers: { "Content-Range": `bytes */${answer.total ?? ""}` }, body: "", bodyBase64: base64Encode(bytes) };
    } catch (caught) {
      const status = refusalInError(caught);
      if (status === null) throw caught;
      return { status, headers: {}, body: "" };
    }
  };

  /** Whether an address is known to be for members, and there is somebody to ask. */
  const members = async (url: string): Promise<boolean> => {
    const identifier = identifierOf(url);
    return identifier !== null && (await restrictedItems(host.kv)).has(identifier) && (await key()) !== null;
  };
  /** An item nobody knew was for members until it was refused. */
  const refused = async (url: string): Promise<boolean> => {
    const identifier = identifierOf(url);
    if (identifier === null || (await key()) === null) return false;
    await noteRestriction(host.kv, identifier, true);
    return true;
  };

  const one = async (request: HostFetchRequest): Promise<HostFetchResponse> => {
    if (await members(request.url)) return await read(request);
    const response = await http.fetch(request);
    return (response.status === 401 || response.status === 403) && (await refused(request.url)) ? await read(request) : response;
  };
  const whole = async ({ url, member, libraryKey, name }: FetchCacheRequest): Promise<FetchCacheResult> =>
    (await save({ get: "file", url, ...(member === undefined ? {} : { member }) }, FILE_MS, libraryKey, name)).result;

  return {
    ...host,
    http: {
      ...http,
      fetch: one,
      fetchToCache: async (request) => {
        // One of another plugin's releases has no address.
        if (request.url === undefined) return await http.fetchToCache(request);
        if (await members(request.url)) return await whole(request);
        try {
          return await http.fetchToCache(request);
        } catch (caught) {
          if (refusalInError(caught) === null || !(await refused(request.url))) throw caught;
          return await whole(request);
        }
      },
      fetchMany: async (requests, options) => {
        const closed = await Promise.all(requests.map(({ url }) => members(url)));
        if (!closed.includes(true)) return await (options === undefined ? http.fetchMany(requests) : http.fetchMany(requests, options));
        return await Promise.all(requests.map(async (request) => await one(request).catch((caught: unknown) => ({ error: { code: "fetch_failed", message: String((caught as { message?: unknown })?.message ?? caught) } }))));
      },
      hash: async (request: HostHashRequest): Promise<HostHashResponse> => {
        if (!(await members(request.url))) return await http.hash(request);
        const { answer } = await ask({ get: "sum", url: request.url }, READ_MS);
        return { size: answer.size ?? 0, ...(answer.sha1 === undefined ? {} : { sha1: answer.sha1 }) };
      },
    },
  };
}
