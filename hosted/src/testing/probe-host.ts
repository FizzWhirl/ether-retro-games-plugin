// The host a probe needs to be honest: real network, guest-shaped data, real KV.
//
// Each of the three properties has hidden a defect before, which is why they are set together
// rather than three separate helpers.
//
//   1. `http.fetch` and `fetchToCache` reach the real internet, so a URL that 404s here 404s on
//      Ether.
//   2. `cache` and `archive` answer `{bodyBase64, size}`, which is what the QuickJS prelude
//      really returns and what the plugin read as "the file is empty" for weeks. The plugin's own
//      `Host` type promises bytes, so this deliberately lies in the same way the guest does.
//   3. KV is a real map, so what is written is the store's own index and not a stub.
//
// Not shipped: `scripts/` is outside the bundle, which is why `node:zlib` is allowed here and
// refused in `src/`.

import { base64Encode } from "../sources/bytes.ts";
import type { Host, HostFetchRequest, HostFetchResponse } from "../host.ts";
import { inflateRawSync } from "node:zlib";

/** The read ceiling the probe host reports: Ether's floor. */
const READ_BYTES = 8 << 20;

/**
 * A host with three properties at once, because each has hidden a defect before:
 *
 *   1. `http.fetch` reaches the real internet, so a URL that 404s here 404s on Ether.
 *   2. `cache` and `archive` answer `{bodyBase64, size}`, which is what the QuickJS prelude
 *      really returns and what the plugin read as "the file is empty" for weeks.
 *   3. KV is a real map, so the written index is the store's own, not a stub.
 */
export function guestShapedLiveHost(): Host {
  const kv = new Map<string, string>();
  const blobs = new Map<string, Uint8Array>();
  let counter = 0;

  const envelope = (data: Uint8Array) => ({
    bodyBase64: base64Encode(data),
    size: data.length,
  });

  const fetchOne = async (request: HostFetchRequest): Promise<HostFetchResponse> => {
    const response = await globalThis.fetch(request.url, {
      method: request.method ?? "GET",
      headers: { "User-Agent": "ether-retro-games-plugin", ...(request.headers ?? {}) },
    });
    return {
      status: response.status,
      headers: {},
      body: await response.text().catch(() => ""),
    };
  };
  const member = (ref: string, index: number): Uint8Array => {
    const found = zipDirectory(blobs.get(ref)!)[index];
    if (found === undefined) throw new Error(`no member ${index}`);
    return zipExtract(blobs.get(ref)!, found);
  };

  return {
    kv: {
      get: (key) => kv.get(key) ?? null,
      put: (key, value) => void kv.set(key, value),
      delete: (key) => void kv.delete(key),
      list: (prefix: string) => [...kv.keys()].filter((key) => key.startsWith(prefix)),
      usage: () => {
        let bytes = 0;
        for (const value of kv.values()) bytes += value.length + 256;
        return { bytes, keys: kv.size, quotaBytes: 50 * 1024 * 1024, quotaKeys: 10_000 };
      },
    },
    runtime: { limits: () => ({ memoryBytes: 384 * 1024 * 1024, readBytes: READ_BYTES }) },
    kinds: {
      upsert: (_kind, items) => ({ accepted: items.length, added: items.length, updated: 0, unchanged: 0 }),
      delete: () => undefined,
      visible: (_kind, ids) => ids,
    },
    http: {
      fetchMany: async (requests) =>
        await Promise.all(
          requests.map(async (request) => {
            try {
              return await fetchOne(request);
            } catch (caught) {
              return { error: { code: "fetch_failed", message: caught instanceof Error ? caught.message : String(caught) } };
            }
          }),
        ),
      hash: (request) => {
        throw new Error(`unavailable: the probe host does not hash ${request.url}`);
      },
      fetch: fetchOne,
      fetchToCache: async (request) => {
        const response = await globalThis.fetch(request.url, {
          method: request.headers === undefined ? "GET" : "GET",
          headers: { "User-Agent": "ether-retro-games-plugin", ...(request.headers ?? {}) },
        });
        if (!response.ok) throw new Error(`HTTP ${response.status} for ${request.url}`);
        const data = new Uint8Array(await response.arrayBuffer());
        const ref = `blob:${++counter}`;
        blobs.set(ref, data);
        return {
          blob: ref,
          size: data.length,
          crc32: "",
          md5: "",
          sha1: "",
          status: response.status,
        };
      },
    },
    cache: {
      // The guest answers these with the envelope, never with bytes. Cast because the plugin's
      // own `Host` type promises bytes: that mismatch is exactly what went unnoticed.
      read: (_ref: string, range: { offset: number; length: number }) =>
        envelope(blobs.get(_ref)!.subarray(range.offset, range.offset + range.length)) as never,
      open: (ref: string) => envelope(blobs.get(ref)!) as never,
      usage: () => ({ bytes: 0, files: 0, quotaBytes: 1024 ** 3, quotaFiles: 10_000 }),
      put: (_libraryKey: string, name: string, data: Uint8Array) => {
        const ref = `blob:${name}`;
        blobs.set(ref, data);
        return ref;
      },
      delete: (ref: string) => void blobs.delete(ref),
      stat: () => {
        throw new Error("no probe hashes a cached blob");
      },
    },
    archive: {
      // A real ZIP reader, because the Hasheous path is the one that failed last and it needs
      // one. Ether's own reader validates member names and inflates; this only has to hand back
      // the same bytes so the parser and the envelope are what is under test.
      list: (ref: string) => zipDirectory(blobs.get(ref)!),
      open: (ref: string, index: number, range: { offset: number; length: number }) => {
        const whole = member(ref, index);
        return envelope(
          whole.subarray(range.offset, Math.min(whole.length, range.offset + range.length)),
        ) as never;
      },
      read: (ref, reads) =>
        reads.map(({ member: index, offset, length }, at) => {
          const body = member(ref, index).subarray(offset, offset + length);
          return { index: at, member: index, size: body.length, bodyBase64: base64Encode(body) };
        }),
      extract: () => {
        throw new Error("unavailable: the probe host does not extract members");
      },
    },
    frontend: {
      streamURL: () => ({ url: "https://ether.test/x" }),
      quickConnect: {
        initiate: () => {
          throw new Error("unavailable: the probe host does not pair");
        },
        poll: () => ({ status: "expired" as const }),
      },
      exchangeCode: () => {
        throw new Error("unavailable: the probe host does not pair");
      },
    },
  };
}

/** The central directory, counted the way Ether counts it (index = position in the listing). */
function zipDirectory(zip: Uint8Array): Array<{ index: number; name: string; size: number }> {
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  let end = -1;
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 65_557); at -= 1) {
    if (view.getUint32(at, true) === 0x06054b50) {
      end = at;
      break;
    }
  }
  if (end < 0) throw new Error("not a ZIP: no end-of-central-directory record");
  const count = view.getUint16(end + 10, true);
  let pos = view.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  const members: Array<{ index: number; name: string; size: number }> = [];
  for (let index = 0; index < count; index += 1) {
    if (view.getUint32(pos, true) !== 0x02014b50) throw new Error("bad central directory");
    const method = view.getUint16(pos + 10, true);
    const compressed = view.getUint32(pos + 20, true);
    const size = view.getUint32(pos + 24, true);
    const nameLength = view.getUint16(pos + 28, true);
    const extraLength = view.getUint16(pos + 30, true);
    const commentLength = view.getUint16(pos + 32, true);
    const local = view.getUint32(pos + 42, true);
    const name = decoder.decode(zip.subarray(pos + 46, pos + 46 + nameLength));
    members.push({ index, name, size, method, compressed, local } as never);
    pos += 46 + nameLength + extraLength + commentLength;
  }
  return members;
}

/** One member's bytes, inflated. Only Store and Deflate are used by these dumps. */
function zipExtract(zip: Uint8Array, member: unknown): Uint8Array {
  const { local, name, method, compressed } = member as {
    local: number;
    name: string;
    method: number;
    compressed: number;
  };
  const view = new DataView(zip.buffer, zip.byteOffset, zip.byteLength);
  const nameLength = view.getUint16(local + 26, true);
  const extraLength = view.getUint16(local + 28, true);
  const start = local + 30 + nameLength + extraLength;
  const raw = zip.subarray(start, start + compressed);
  if (method === 0) return raw;
  if (method === 8) return new Uint8Array(inflateRawSync(raw));
  throw new Error(`${name}: unsupported ZIP method ${method}`);
}
