/**
 * `maintain_bench_steps.ts` inside a QuickJS guest, replaying what `maintain_bench.ts --record` read.
 *
 * Bundled with esbuild (IIFE) and run by a small Go program on Ether's own QuickJS build
 * (`third_party/qjs` at the pin, with Ether's native TextDecoder and base64 decoder), which sets
 * `__benchData` to the recorded JSON, calls `__benchRun(slug, sample)` and awaits it:
 *
 *   npx esbuild scripts/maintain_bench_guest.ts --bundle --format=iife --outfile=<out.js>
 *
 * The host answers from memory, so the figures are the guest's compute only. Each answer still
 * crosses the way Ether's does: a KV value and a write's arguments through JSON, a blob range as bytes
 * decoded natively from base64. What a real host call adds on top (wazero's crossing, SQLite, the
 * cache's file read) is not in them.
 */
import type { Host } from "../src/host.ts";
import { runSteps, type Step } from "./maintain_bench_steps.ts";
import type { OneGameOneRom } from "../src/intake/one-game-one-rom.ts";

declare const __benchData: string;
declare function __ether_b64_decode(text: string): ArrayBuffer;

function replayHost(): { host: Host; plan: OneGameOneRom | undefined } {
  const data = JSON.parse(__benchData) as { kv: Record<string, string | null>; reads: Record<string, string>; plan?: OneGameOneRom };
  const kv = new Map<string, string>();
  for (const [key, value] of Object.entries(data.kv)) if (value !== null) kv.set(key, value);
  const blobs = new Map<string, string>();
  let written = 0;
  const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T;
  const host = {
    kv: {
      get: (key: string) => wire(kv.get(key) ?? null),
      put: (key: string, value: string) => {
        JSON.stringify([key, value]);
        kv.set(key, value);
        return null;
      },
      delete: (key: string) => {
        kv.delete(key);
        return null;
      },
      list: () => [],
      usage: () => ({ bytes: 0, keys: 0 }),
    },
    cache: {
      read: (ref: string, range: { offset: number; length: number }) => {
        const own = blobs.get(ref);
        if (own !== undefined) return new TextEncoder().encode(own).subarray(range.offset, range.offset + range.length);
        const recorded = data.reads[`${ref}|${range.offset}|${range.length}`];
        if (recorded === undefined) throw new Error(`host_error: blobcache: blob not found (${ref})`);
        return new Uint8Array(__ether_b64_decode(recorded));
      },
      put: (libraryKey: string, name: string, text: string) => {
        JSON.stringify([libraryKey, name, text]);
        written += 1;
        const ref = `blob:${written.toString(16).padStart(64, "0")}`;
        blobs.set(ref, text);
        return { blob: ref };
      },
      delete: () => null,
    },
    http: { fetch: () => ({ status: 599, headers: {}, body: "" }) },
    runtime: { limits: () => ({ memoryBytes: 384 << 20, readBytes: 8 << 20 }) },
  };
  return { host: host as unknown as Host, plan: data.plan };
}

/**
 * Objects held for the whole run, as a long-lived instance holds its memos (listings, matchers, search
 * text, LaunchBox indexes): QuickJS's cycle collector walks every live object, so a larger heap may
 * make the same work slower. `__benchRun(slug, sample, ballast)` holds `ballast` small objects.
 */
const held: unknown[] = [];

(globalThis as Record<string, unknown>).__benchRun = async (slug: string, _sample: number, ballast = 0): Promise<string> => {
  for (let i = 0; i < ballast; i += 1) held.push({ id: i, title: `ballast ${i}`, parts: [{ rom: `r${i}` }] });
  const steps: Step[] = [];
  const clock = typeof performance !== "undefined" ? () => performance.now() : () => Date.now();
  const replay = replayHost();
  await runSteps(replay.host, slug, clock, (step) => steps.push(step), replay.plan).catch((caught: unknown) =>
    steps.push({ label: `stopped: ${caught instanceof Error ? caught.message : String(caught)}`, ms: 0 }),
  );
  return JSON.stringify(steps);
};
