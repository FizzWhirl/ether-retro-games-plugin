/**
 * The steps `maintain_bench.ts` times, written once so the same code runs under Node and, bundled,
 * in Ether's QuickJS guest (`maintain_bench_guest.ts`). Each step is the real plugin code a map
 * phase runs; `host` is whatever the caller wired, and `clock` its best clock.
 */
import type { Host } from "../src/host.ts";
import { IndexStore } from "../src/sources/store.ts";
import { groupKeysOf, oneGameOneRom, rankOf, type OneGameOneRom } from "../src/intake/one-game-one-rom.ts";
import { parseQualifiers } from "../src/sources/titles.ts";

export interface Step {
  label: string;
  ms: number;
}

/**
 * `plan`: also time what a publish plan does first (`Publisher.publish`): every game read, then 1G1R
 * with this selection, uncut, over the whole platform.
 */
export async function runSteps(
  host: Host,
  slug: string,
  clock: () => number,
  onStep: (step: Step) => void,
  plan?: OneGameOneRom,
): Promise<void> {
  const timed = async <T>(label: string, work: () => Promise<T> | T): Promise<T> => {
    const t = clock();
    const out = await work();
    onStep({ label, ms: clock() - t });
    return out;
  };
  const store = new IndexStore(host.kv, host);
  const meta = await store.platform(slug);
  if (meta === null) throw new Error(`${slug}: no index meta`);


  if (plan !== undefined) {
    const all = await timed(`plan: store.games, all ${meta.games}`, () => store.games(slug, 0, meta.games));
    for (const n of [Math.floor(all.length / 4), all.length]) {
      await timed(`plan: oneGameOneRom over ${n} games`, () => oneGameOneRom(all.slice(0, n), plan));
    }
    // Its parts, each over every game: which one is the guest's cost.
    const parsed = await timed(`plan: parseQualifiers × ${all.length}`, () => all.map((game) => parseQualifiers(game.title)));
    await timed(`plan: groupKeysOf × ${all.length}`, () => all.map((game, at) => groupKeysOf(game, undefined, parsed[at])));
    await timed(`plan: rankOf × ${all.length}`, () => all.map((game, at) => rankOf(game, plan, parsed[at])));
  }
}
