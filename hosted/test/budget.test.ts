// How long a call may run.
//
// A viewer path has two limits: the deadline in `X-Ether-Deadline`, and governance units (one per
// 100 µs). Since v0.3.15 the units follow the route's deadline and `runtime.limits()` reports the
// call's effective figures (ether#572); an owner ceiling can still make the units the smaller.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  DEFAULT_GRANT_DEADLINE_MS,
  budgetFor,
  isKindSyncPath,
  isViewerPath,
  parseDuration,
  remainingMs,
  routeDeadlineMs,
  viewerDownloadBytes,
} from "../src/intake/budget.ts";
import type { PluginRuntimeLimits } from "../src/host.ts";

const MiB = 1024 * 1024;
const NOW = Date.parse("2026-11-18T10:00:00Z");
const clock = () => NOW;
const RESOLVE = "/ether/v1/kinds/platform/resolve";

/** A host whose `runtime.limits()` answers `limits` (nothing usable when absent). */
function hostReporting(limits: PluginRuntimeLimits = {}) {
  return { runtime: { limits: () => limits } };
}
const header = (ms: number) => ({ "x-ether-deadline": new Date(NOW + ms).toISOString() });

describe("a viewer call's budget", () => {
  it("believes the host's report of the effective limits", async () => {
    // Inside `/resolve` Ether reports `deadline: "5s"` and `unitBudget: 50000`.
    const budget = await budgetFor(
      { path: RESOLVE, headers: header(5_000), host: hostReporting({ deadline: "5s", unitBudget: 50_000 }) },
      clock,
    );
    assert.equal(budget.ms, 5_000);
  });

  it("takes the reported unit budget when it is tighter than the deadline", async () => {
    // An owner ceiling can lower units below the route's deadline; the smaller still wins.
    const budget = await budgetFor(
      { path: RESOLVE, headers: header(5_000), host: hostReporting({ deadline: "5s", unitBudget: 20_000 }) },
      clock,
    );
    assert.equal(budget.ms, 2_000);
    assert.equal(budget.boundBy, "reported-units");
  });

  it("is the deadline when the host reports no limits", async () => {
    const budget = await budgetFor({ path: RESOLVE, headers: header(5_000), host: hostReporting() }, clock);
    assert.equal(budget.ms, 5_000);
  });

  it("never raises a deadline the host has already shortened", async () => {
    const budget = await budgetFor(
      { path: RESOLVE, headers: header(300), host: hostReporting({ deadline: "5s", unitBudget: 50_000 }) },
      clock,
    );
    assert.equal(budget.ms, 300);
    assert.equal(budget.boundBy, "deadline");
    assert.equal(budget.deadlineAt, NOW + 300);
  });
});

describe("a background call's budget", () => {
  it("is the header's deadline, with no governance clamp", async () => {
    const budget = await budgetFor({ path: "/ether/job/maintain", headers: header(90_000), host: hostReporting() }, clock);
    assert.equal(budget.ms, 90_000);
    assert.equal(budget.viewer, false);
  });

  it("falls back to the granted deadline for a job with no header", async () => {
    const budget = await budgetFor({ path: "/ether/job/build-catalogue", headers: {}, host: hostReporting() }, clock);
    assert.equal(budget.ms, DEFAULT_GRANT_DEADLINE_MS);
    assert.equal(DEFAULT_GRANT_DEADLINE_MS, 12 * 60 * 60 * 1000, "the manifest asks none, so the owner's default");
  });
});

describe("the route table", () => {
  it("matches wasm.EffectiveDeadline, with granted paths on the grant", () => {
    assert.equal(routeDeadlineMs(RESOLVE), 12_000);
    assert.equal(routeDeadlineMs("/ether/v1/kinds/platform/live/resolve"), 5_000);
    assert.equal(routeDeadlineMs("/ether/v1/kinds/platform/match"), 5_000);
    assert.equal(routeDeadlineMs("/ether/v1/kinds/platform/items"), 10_000);
    assert.equal(routeDeadlineMs("/ether/view/catalogue"), 2_000);
    assert.equal(routeDeadlineMs("/ether/test"), 15_000);
    assert.equal(routeDeadlineMs("/ether/health"), 5_000);
    assert.equal(routeDeadlineMs("/ether/v1/setup/catalogue/test"), 20_000);
    assert.equal(routeDeadlineMs("/ether/job/maintain"), DEFAULT_GRANT_DEADLINE_MS);
    assert.equal(routeDeadlineMs("/ether/action/build"), DEFAULT_GRANT_DEADLINE_MS);
    // A kind's background sync runs on the grant since v0.3.15, not a viewer's ten seconds.
    assert.equal(routeDeadlineMs("/ether/v1/kinds/platform/browse"), DEFAULT_GRANT_DEADLINE_MS);
    assert.equal(routeDeadlineMs("/ether/v1/kinds/platform/changes"), DEFAULT_GRANT_DEADLINE_MS);
    // The schedule's own route is not granted: it only starts a job.
    assert.equal(routeDeadlineMs("/ether/schedule/maintain"), 30_000);
    // The adapter's routes arrive stripped to `/api/…`; through the proxy they are the default arm.
    assert.equal(routeDeadlineMs("/api/roms"), 30_000);
  });

  it("knows which paths governance squeezes", () => {
    assert.equal(isViewerPath(RESOLVE), true);
    assert.equal(isViewerPath("/ether/job/prepare-item"), false);
    assert.equal(isViewerPath("/api/roms"), false);
    assert.equal(isKindSyncPath("/ether/v1/kinds/platform/browse"), true);
    assert.equal(isViewerPath("/ether/v1/kinds/platform/browse"), false, "background sync is not a viewer path");
  });
});

describe("reading the declared deadline", () => {
  it("returns the time left before the host's deadline", () => {
    assert.equal(remainingMs(header(5_000), 1, clock), 5_000);
  });

  it("treats a deadline already passed as zero, so nothing starts", () => {
    assert.equal(remainingMs(header(-10_000), 1, clock), 0);
  });

  it("falls back when the header is absent or unreadable", () => {
    assert.equal(remainingMs(undefined, 1234, clock), 1234);
    assert.equal(remainingMs({}, 1234, clock), 1234);
    assert.equal(remainingMs({ "x-ether-deadline": "not a date" }, 1234, clock), 1234);
  });
});

describe("Go durations", () => {
  it("parses what Ether reports", () => {
    assert.equal(parseDuration("5s"), 5_000);
    assert.equal(parseDuration("2h"), 7_200_000);
    assert.equal(parseDuration("1h30m"), 5_400_000);
    assert.equal(parseDuration("500ms"), 500);
    assert.equal(parseDuration("soon"), null);
    assert.equal(parseDuration("5s and change"), null);
  });
});

describe("sizing a playback download", () => {
  it("allows 512 KiB a second", () => {
    // The measured ceiling: a typical per-game archive is ~93 KiB, medians 11 and 324 KiB.
    assert.equal(viewerDownloadBytes(1_000), 512 * 1024);
  });

  it("covers the p90 SNES archive once a resolve gets its five seconds", () => {
    // Measured on no-intro_snes_example: p90 1.61 MiB. Half the budget at the slowest rate seen (1 MB/s).
    assert.ok(viewerDownloadBytes(5_000) >= 1.61 * MiB);
    assert.ok(viewerDownloadBytes(5_000) < 4 * MiB, "and leaves half the budget for the handshake and digest");
  });

  it("offers nothing when no time is left", () => {
    assert.equal(viewerDownloadBytes(0), 0);
    assert.equal(viewerDownloadBytes(-5), 0);
  });
});
