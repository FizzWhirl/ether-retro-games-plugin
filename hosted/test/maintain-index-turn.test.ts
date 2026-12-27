// Set indexes starved behind a long publish and re-import (2026-12-18, test instance at 0.60.143):
// after a day of format bumps, 26 set indexes stayed due for hours while Amiga's publish (10–26 s a
// window) and re-import (8–21 s) took every slice. The early index, meant to go first on alternate
// slices, could never start: it kept publishing's 8 s window and the tail free (19 − 10 < 10 s) and was
// given half of what was left (9.5 s, under its 10 s estimate). The late index came after a publish that
// ran past the slice. Reproduced here on the real scheduler (`runPhases`) with the live costs.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { runPhases, type Phase } from "../src/intake/maintain-schedule.ts";

const SLICE_MS = 20_000;
const TAIL_MS = 2_000;
const PUBLISH_WINDOW_MS = 8_000;
const INDEX_ESTIMATE_MS = 10_000;
const INGEST_ESTIMATE_MS = 6_000;
/** `setup 0.8–2.0 s` live. */
const SETUP_MS = 1_000;

function slice() {
  let t = 1_000_000;
  const startedAt = t;
  return {
    spend: (ms: number) => {
      t += ms;
    },
    options: { remaining: () => SLICE_MS - (t - startedAt), sliceMs: SLICE_MS, tailMs: TAIL_MS, clock: () => t },
  };
}

/** The slice as `maintain` orders it, with a publish and a re-import always due, and set indexes due. */
function phases(s: ReturnType<typeof slice>, indexFirst: boolean, ran: string[]): Phase[] {
  // As `buildDueIndex`: starts only with its estimate left and a share of at least that, then reads
  // sets to its deadline.
  const index: Phase["run"] = (budget) => {
    if (!budget.canStart(INDEX_ESTIMATE_MS) || budget.shareMs < INDEX_ESTIMATE_MS) return Promise.resolve(false);
    ran.push("index");
    s.spend(Math.min(budget.remaining(), budget.shareMs));
    return Promise.resolve(true);
  };
  return [
    { name: "early index", share: 1 / 2, aheadOfHolds: () => indexFirst, run: (budget) => (indexFirst ? index(budget) : Promise.resolve(false)) },
    {
      name: "publish",
      holdsMs: PUBLISH_WINDOW_MS,
      run: (budget) => {
        if (!budget.canStart(PUBLISH_WINDOW_MS)) return Promise.resolve(false);
        ran.push("publish");
        s.spend(26_000);
        return Promise.resolve(true);
      },
    },
    {
      name: "re-import",
      run: (budget) => {
        if (!budget.canStart(INGEST_ESTIMATE_MS)) return Promise.resolve(false);
        ran.push("re-import");
        s.spend(9_000);
        return Promise.resolve(true);
      },
    },
    { name: "index", run: index },
  ];
}

describe("set indexes while a large platform publishes and re-imports", () => {
  it("get a turn every other slice, and publishing keeps the slices between", async () => {
    const ran: string[] = [];
    for (let n = 0; n < 4; n += 1) {
      const s = slice();
      s.spend(SETUP_MS);
      await runPhases(phases(s, n % 2 === 0, ran), s.options);
    }
    assert.equal(ran.filter((name) => name === "index").length, 2, ran.join(", "));
    assert.equal(ran.filter((name) => name === "publish").length, 2, ran.join(", "));
  });
});
