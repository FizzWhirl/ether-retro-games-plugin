// The maintenance slice's scheduler (`intake/maintain-schedule.ts`), with stand-in phases: the order,
// the time each phase is given, and whether the slice did work.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { runPhases, type Phase, type PhaseBudget } from "../src/intake/maintain-schedule.ts";

/** A slice on a clock the test moves: `remaining` counts down from `sliceMs` as `advance` is called. */
function slice(sliceMs: number, tailMs: number) {
  let t = 1_000_000;
  const startedAt = t;
  const ended: string[] = [];
  return {
    clock: () => t,
    advance: (ms: number) => {
      t += ms;
    },
    ended,
    options: { remaining: () => sliceMs - (t - startedAt), sliceMs, tailMs, clock: () => t, onPhaseEnd: (name: string) => ended.push(name) },
  };
}

const phase = (name: string, run: (budget: PhaseBudget) => Promise<boolean> | boolean, extra: Partial<Phase> = {}): Phase => ({
  name,
  run: async (budget) => await run(budget),
  ...extra,
});

describe("a maintenance slice's phases", () => {
  it("run in the order listed, each ended in turn", async () => {
    const s = slice(20_000, 2_000);
    const ran: string[] = [];
    await runPhases(["a", "b", "c"].map((name) => phase(name, () => (ran.push(name), false))), s.options);
    assert.deepEqual(ran, ["a", "b", "c"]);
    assert.deepEqual(s.ended, ["a", "b", "c"]);
  });

  it("did work when any phase says so, and not otherwise", async () => {
    const s = slice(20_000, 2_000);
    assert.equal(await runPhases([phase("a", () => false), phase("b", () => true), phase("c", () => false)], s.options), true);
    assert.equal(await runPhases([phase("a", () => false), phase("b", () => false)], s.options), false);
  });

  it("keep free what the phases ahead hold and the tail, and only while they are ahead", async () => {
    const s = slice(20_000, 2_000);
    const reserves = new Map<string, number>();
    const seen = (name: string) => phase(name, (budget) => (reserves.set(name, budget.reserveMs), false));
    await runPhases([seen("maps"), phase("publish", (budget) => (reserves.set("publish", budget.reserveMs), false), { holdsMs: 8_000 }), seen("smart")], s.options);
    assert.equal(reserves.get("maps"), 8_000 + 2_000, "before publishing: its window and the tail");
    assert.equal(reserves.get("publish"), 2_000);
    assert.equal(reserves.get("smart"), 2_000, "after publishing: the tail alone");
  });

  it("stop a piece at its share of the slice from now, or before the reserve, but never before its minimum", async () => {
    const s = slice(20_000, 2_000);
    const stops: number[] = [];
    await runPhases(
      [
        phase(
          "maps",
          (budget) => {
            stops.push(budget.pieceStopAt(1_000) - s.clock()); // min(20 s - 10 s reserve, 10 s share)
            s.advance(9_000);
            stops.push(budget.pieceStopAt(1_000) - s.clock()); // 11 s - 10 s reserve = 1 s
            s.advance(1_500);
            stops.push(budget.pieceStopAt(4_000) - s.clock()); // past the reserve: the minimum
            return false;
          },
          { share: 1 / 2 },
        ),
        phase("publish", () => false, { holdsMs: 8_000 }),
      ],
      s.options,
    );
    assert.deepEqual(stops, [10_000, 1_000, 4_000]);
  });

  it("take what a phase already ran off its share when the share is the whole phase's", async () => {
    const s = slice(20_000, 2_000);
    const stops: number[] = [];
    await runPhases(
      [
        phase(
          "smart",
          (budget) => {
            stops.push(budget.phaseStopAt(1_000) - s.clock()); // min(18 s, 10 s)
            s.advance(6_000);
            stops.push(budget.phaseStopAt(1_000) - s.clock()); // min(12 s, 10 s) - 6 s
            return false;
          },
          { share: 1 / 2 },
        ),
      ],
      s.options,
    );
    assert.deepEqual(stops, [10_000, 4_000]);
  });

  it("are over their share once they have run past it, and never when they have none", async () => {
    const s = slice(20_000, 2_000);
    const over: boolean[] = [];
    await runPhases(
      [
        phase(
          "maps",
          (budget) => {
            over.push(budget.overShare());
            s.advance(10_001);
            over.push(budget.overShare());
            return false;
          },
          { share: 1 / 2 },
        ),
        phase("uncapped", (budget) => (over.push(budget.overShare(), budget.shareMs === Number.POSITIVE_INFINITY), false)),
      ],
      s.options,
    );
    assert.deepEqual(over, [false, true, false, true]);
  });

  it("may start a step only with its estimate left", async () => {
    const s = slice(5_000, 0);
    const starts: boolean[] = [];
    await runPhases([phase("a", (budget) => (starts.push(budget.canStart(5_000), budget.canStart(5_001)), false))], s.options);
    assert.deepEqual(starts, [true, false]);
  });
});

describe("a family of phases (the maps, ADR-0035 amendment of 2026-12-05)", () => {
  it("shares one share, counted from the first of them to start", async () => {
    const s = slice(20_000, 2_000);
    const stops: number[] = [];
    await runPhases(
      [
        phase("cover", (budget) => (stops.push(budget.pieceStopAt(1_000) - s.clock()), s.advance(6_000), true), { share: 1 / 2, family: "maps" }),
        phase("media", (budget) => (stops.push(budget.pieceStopAt(1_000) - s.clock()), true), { share: 1 / 2, family: "maps" }),
      ],
      s.options,
    );
    // The family's half is 10 s; the cover map used 6, so the media map may run to 4.
    assert.deepEqual(stops, [10_000, 4_000]);
  });

  it("guarantees its minimum to the first piece only: once the family has worked, an exhausted share starts nothing", async () => {
    const s = slice(20_000, 2_000);
    const started: Array<[string, boolean]> = [];
    await runPhases(
      [
        phase("cover", (budget) => (started.push(["cover", budget.canStart(8_000)]), s.advance(11_000), true), { share: 1 / 2, family: "maps" }),
        phase("media", (budget) => (started.push(["media", budget.canStart(1_000)]), false), { share: 1 / 2, family: "maps" }),
      ],
      s.options,
    );
    assert.deepEqual(started, [
      ["cover", true],
      ["media", false],
    ]);
  });

  it("a family that did no work leaves its next member the guaranteed piece", async () => {
    const s = slice(20_000, 2_000);
    let stop = 0;
    await runPhases(
      [
        phase("cover", () => (s.advance(9_000), false), { share: 1 / 2, family: "maps" }),
        phase("media", (budget) => ((stop = budget.pieceStopAt(6_000) - s.clock()), false), { share: 1 / 2, family: "maps" }),
      ],
      s.options,
    );
    assert.equal(stop, 6_000);
  });
});

describe("canStart keeps the reserve", () => {
  it("a step starts only when it would end before the later phases' holds and the tail", async () => {
    const s = slice(20_000, 2_000);
    const answers: boolean[] = [];
    await runPhases(
      [
        phase("early", (budget) => (answers.push(budget.canStart(10_000), budget.canStart(10_001)), false)),
        phase("publish", () => false, { holdsMs: 8_000 }),
      ],
      s.options,
    );
    assert.deepEqual(answers, [true, false]);
  });

  it("a hold given as a function is read when the earlier phase starts", async () => {
    const s = slice(20_000, 2_000);
    let due = false;
    const answers: boolean[] = [];
    const list = [phase("early", (budget) => (answers.push(budget.canStart(17_000)), false)), phase("publish", () => false, { holdsMs: () => (due ? 8_000 : 0) })];
    await runPhases(list, s.options);
    due = true;
    await runPhases(list, slice(20_000, 2_000).options);
    assert.deepEqual(answers, [true, false]);
  });
});

describe("a phase ahead of the holds (the set index's turn)", () => {
  it("keeps only the tail free, not what the later phases hold, while it says it goes ahead", async () => {
    const answers: Array<[boolean, number]> = [];
    let ahead = true;
    const list = [
      phase("early index", (budget) => (answers.push([budget.canStart(10_000), budget.reserveMs]), false), { aheadOfHolds: () => ahead, share: 1 / 2 }),
      phase("publish", () => false, { holdsMs: 8_000 }),
    ];
    const s = slice(20_000, 2_000);
    s.advance(1_000); // the slice's setup
    await runPhases(list, s.options);
    ahead = false;
    const t = slice(20_000, 2_000);
    t.advance(1_000);
    await runPhases(list, t.options);
    assert.deepEqual(answers, [
      [true, 2_000],
      [false, 10_000],
    ]);
  });
});
