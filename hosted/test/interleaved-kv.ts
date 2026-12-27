// A KV that yields to the event loop a varying number of times before each call, so calls made "at
// once" with `Promise.all` interleave the way calls in separate Ether instances can. Seeded, so a
// failing trial can be replayed.

import type { Host, KvService } from "../src/host.ts";

export function interleaved(kv: KvService, seed: number): KvService {
  const pause = pauses(seed);
  return {
    get: async (key) => {
      await pause();
      return await kv.get(key);
    },
    put: async (key, value) => {
      await pause();
      await kv.put(key, value);
    },
    delete: async (key) => {
      await pause();
      await kv.delete(key);
    },
    list: async (prefix) => {
      await pause();
      return await kv.list(prefix);
    },
    usage: () => kv.usage(),
  };
}

/** A host whose KV and durable bytes both yield, for calls that overlap in either. */
export function interleavedHost(host: Host, seed: number): Host {
  const pause = pauses(seed + 7919);
  const { cache } = host;
  return Object.assign(Object.create(host) as Host, {
    kv: interleaved(host.kv, seed),
    cache: Object.assign(Object.create(cache) as Host["cache"], {
      put: async (...args: Parameters<typeof cache.put>) => {
        await pause();
        return await cache.put(...args);
      },
      read: async (...args: Parameters<typeof cache.read>) => {
        await pause();
        return await cache.read(...args);
      },
      delete: async (...args: Parameters<typeof cache.delete>) => {
        await pause();
        return await cache.delete(...args);
      },
    }),
  });
}

function pauses(seed: number): () => Promise<void> {
  let state = (seed * 2654435761 + 1) >>> 0;
  const random = (): number => {
    state = (state * 1103515245 + 12345) >>> 0;
    return state >>> 16;
  };
  return async () => {
    for (let n = random() % 4; n > 0; n -= 1) await new Promise<void>((resolve) => setImmediate(resolve));
  };
}
