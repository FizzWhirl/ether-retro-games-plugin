// The three stores of a player's own bytes, built together for one viewer (ADR-0085).
//
// A save and a state can hold identical bytes, and so can two viewers' saves: a durable ref is the
// bytes' SHA-256 (`intake/durable.ts`), so they share one blob; so may a screenshot. Records are each viewer's own, but a
// blob is deleted only when no save, state or screenshot of **any** viewer names it any more.

import type { Host } from "../host.ts";
import { KeptBytes } from "./kept-bytes.ts";
import { forgetSave, savedBlobs, SaveStore } from "./saves.ts";
import { screenshotBlobs, ScreenshotStore } from "./screenshots.ts";
import { isOnlyThumbnail, stateBlobs, StateStore } from "./states.ts";
import type { Viewer } from "./viewer.ts";

export function saveStore(host: Host, viewer: Viewer): SaveStore {
  return new SaveStore(host, viewer, keptBytes(host));
}

export function stateStore(host: Host, viewer: Viewer): StateStore {
  return new StateStore(host, viewer, keptBytes(host));
}

export function screenshotStore(host: Host, viewer: Viewer): ScreenshotStore {
  return new ScreenshotStore(host, viewer, keptBytes(host));
}

/** The bytes of every viewer's keepsakes. The maintenance job sweeps the ones no record names. */
export function keptBytes(host: Host): KeptBytes {
  return new KeptBytes(host, {
    // Asked only before a delete, so reading every viewer's records is the price of never deleting bytes
    // someone still holds.
    naming: async (refs) => {
      const keys = new Map<string, string[]>();
      for (const blobs of [savedBlobs, stateBlobs, screenshotBlobs]) {
        for (const record of await blobs(host.kv)) {
          for (const ref of record.refs) if (refs.has(ref)) keys.set(ref, [...(keys.get(ref) ?? []), record.key]);
        }
      }
      return keys;
    },
    forget: async (key, gone) => {
      if (await isOnlyThumbnail(host.kv, key, gone)) return;
      await forgetSave(host.kv, key);
      await host.kv.delete(key);
    },
  });
}
