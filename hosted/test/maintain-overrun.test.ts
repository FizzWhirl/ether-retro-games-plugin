// The maintenance slice's overrun of 2026-12-05 (docs/audits/2026-12-05-maintenance-overruns.md),
// reproduced on the real scheduler (`runPhases`) with stand-in phases that spend time the way the map
// phases did on the test instance: what a phase reads before it asks for its stop time, then the
// stop time, then a setup inside it, then pieces until the stop time, the last piece run whole.
//
// The costs are the live ones for Amiga during the owner's Build, about three times what Ether's QuickJS
// measured offline (`scripts/maintain_bench.ts`): the cover map's staleness reads 0.5 s, its matcher
// 3 s cold and 2.6 s a 1,000-game piece; the media map's title list 2 s (read and split before its stop
// time), its image table and LaunchBox index 2 s, and 0.65 s a 1,000-title piece.
//
// On 0.60.34 the maps took 11.3 s and 8.6 s here, 20.7 s with the setup, and the import
// never started. With the maps as one family under one share, `canStart` honouring the reserve, and a
// piece started only when it would end by its stop time, the media map waits for a later slice and the
// import starts.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { runPhases, type Phase, type PhaseBudget } from "../src/intake/maintain-schedule.ts";

const SLICE_MS = 20_000;
const TAIL_MS = 2_000;
const PUBLISH_WINDOW_MS = 8_000;
const COVER_MAP_ESTIMATE_MS = 8_000;
const MEDIA_MAP_ESTIMATE_MS = 6_000;
const INGEST_ESTIMATE_MS = 6_000;
/** Reading every platform's state before the phases: `setup 0.8 s` live. */
const SETUP_MS = 800;

function slice() {
  let t = 1_000_000;
  const startedAt = t;
  const laps: Array<[string, number]> = [];
  let lapAt = t;
  return {
    now: () => t,
    spend: (ms: number) => {
      t += ms;
    },
    /** What `maintain` does before the phases, which is its own lap. */
    setup: (ms: number) => {
      t += ms;
      lapAt = t;
    },
    took: () => t - startedAt,
    laps,
    options: {
      remaining: () => SLICE_MS - (t - startedAt),
      sliceMs: SLICE_MS,
      tailMs: TAIL_MS,
      clock: () => t,
      onPhaseEnd: (name: string) => {
        laps.push([name, t - lapAt]);
        lapAt = t;
      },
    },
  };
}

/** A map phase as `maintain` writes one: skip unless a piece may start, then pieces until the stop time. */
function mapPhase(s: ReturnType<typeof slice>, name: string, estimateMs: number, beforeMs: number, setupMs: number, pieceMs: number): Phase {
  return {
    name,
    share: 1 / 2,
    family: "maps",
    run: (budget: PhaseBudget) => {
      if (!budget.canStart(estimateMs)) return Promise.resolve(false);
      s.spend(beforeMs);
      const stopAt = budget.pieceStopAt(estimateMs);
      s.spend(setupMs);
      // A piece starts only when it would still end by the stop time (the first always runs).
      do s.spend(pieceMs);
      while (s.now() + pieceMs < stopAt);
      return Promise.resolve(true);
    },
  };
}

function phases(s: ReturnType<typeof slice>, imported: string[]): Phase[] {
  return [
    mapPhase(s, "cover maps", COVER_MAP_ESTIMATE_MS, 500, 3_000, 2_600),
    mapPhase(s, "media maps", MEDIA_MAP_ESTIMATE_MS, 2_000, 2_000, 650),
    { name: "publish", holdsMs: PUBLISH_WINDOW_MS, run: () => Promise.resolve(false) },
    {
      name: "import",
      run: (budget) => {
        if (budget.canStart(INGEST_ESTIMATE_MS)) {
          imported.push("a lost platform");
          s.spend(INGEST_ESTIMATE_MS);
        }
        return Promise.resolve(imported.length > 0);
      },
    },
  ];
}

describe("a slice with two maps due on a large platform", () => {
  it("the maps share one budget, and the import still starts", async () => {
    const s = slice();
    const imported: string[] = [];
    s.setup(SETUP_MS);
    await runPhases(phases(s, imported), s.options);
    assert.deepEqual(imported, ["a lost platform"]);
    assert.equal(s.laps.find(([name]) => name === "cover maps")![1], 8_700);
    assert.equal(s.laps.find(([name]) => name === "media maps")![1], 0, "the family's share is spent: a later slice");
    assert.equal(s.took(), 15_500);
  });
});
