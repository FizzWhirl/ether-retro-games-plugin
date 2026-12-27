/**
 * How long a call may run: one module, one answer per call.
 *
 * Every handler asks {@link budgetFor} and nothing else holds a figure for what the host allows.
 * Policy caps — "a maintenance slice should stay short" — stay with the code that chooses them
 * (`MAINTAIN_JOB_BUDGET_MS`); this module answers only what the **host** permits.
 *
 * Three sources, most specific first:
 *
 * 1. **`X-Ether-Deadline`**, an absolute RFC 3339 time Ether sends on every call
 *    (`Manager.callOnce`). It already reflects the route's deadline and any promotion.
 * 2. **`runtime.limits()`**, on a viewer path, because a viewer call also has governance units (one
 *    per 100 µs of wall time). A viewer path's unit budget is derived from its own deadline
 *    (`wasm.UnitsForDeadline`), and `runtime.limits()` reports the call's effective figures
 *    (`deadline: "12s"`, `unitBudget: 120000` inside `/resolve` since `integration/0324`; ether#572). An owner ceiling can
 *    still make the units the smaller limit, so the report is read and the smaller wins.
 * 3. **The route table**, mirroring `wasm.DeadlineFor` and `GrantedLimitsPath`, for a call without
 *    the header (a test, or a probe).
 */

import type { Host } from "../host.ts";
import { HOST_DEFAULT_CEILINGS } from "../limits.ts";

/** One governance unit per this much wall time (`WallUnitInterval`, `internal/plugins/wasm/wasm.go`). */
export const MS_PER_UNIT = 0.1;

/**
 * The deadline `/ether/job/` and friends are promoted to when a call carries no header: the owner's
 * default ceiling, since the manifest asks none of its own (ADR-0065). A real call states its own
 * in `X-Ether-Deadline`.
 */
export const DEFAULT_GRANT_DEADLINE_MS = defaultGrantDeadline();

function defaultGrantDeadline(): number {
  const ms = parseDuration(HOST_DEFAULT_CEILINGS.deadline);
  if (ms === null) throw new Error(`HOST_DEFAULT_CEILINGS.deadline is not a duration: ${HOST_DEFAULT_CEILINGS.deadline}`);
  return ms;
}

/** `wasm.KindSyncPath`: a kind's background catalogue sync, which runs on the granted limits. */
export function isKindSyncPath(path: string): boolean {
  return path.startsWith("/ether/v1/kinds/") && (path.endsWith("/browse") || path.endsWith("/changes"));
}

/** `wasm.GrantedLimitsPath`: the paths that run on the plugin's granted deadline and unit budget. */
export function isGrantedPath(path: string): boolean {
  return (
    isKindSyncPath(path) ||
    ["/ether/job/", "/ether/v1/setup/", "/ether/action/", "/ether/tool/"].some((prefix) => path.startsWith(prefix)) ||
    path === "/ether/event"
  );
}

/**
 * The deadline Ether gives a path when it sends no header: `wasm.EffectiveDeadline` —
 * the granted deadline for a granted path, otherwise `DeadlineFor`'s route figure.
 *
 * A RomM call arrives as `/ether/v1/frontend/romm/api/…`, which is the `default` arm (30 s); the
 * dispatcher strips it to `/api/…`, so that prefix is read as the adapter.
 */
export function routeDeadlineMs(path: string): number {
  const p = path;
  // `TestSetupStep` caps a setup step at 20 s itself, whatever the grant.
  if (p.startsWith("/ether/v1/setup/")) return 20_000;
  if (isGrantedPath(p)) return DEFAULT_GRANT_DEADLINE_MS;
  if (p.startsWith("/ether/configure") || p.startsWith("/ether/health")) return 5_000;
  if (p.startsWith("/ether/test")) return 15_000;
  if (p.startsWith("/ether/options") || p.startsWith("/ether/view")) return 2_000;
  if (p.startsWith("/ether/open") || p.startsWith("/stream/")) return 3_000;
  if (["/meta/", "/ether/metadata/", "/catalog/", "/ether/markers"].some((prefix) => p.startsWith(prefix))) return 10_000;
  if (p.startsWith("/subtitles/") || p.startsWith("/ether/subtitles/")) return 5_000;
  // A playback resolve has 12 s since `integration/0324` (`91cf0a5`); a match, and Live TV's resolve, 5 s.
  if (p.startsWith("/ether/v1/kinds/")) {
    if (p.endsWith("/live/resolve") || p.endsWith("/match")) return 5_000;
    return p.endsWith("/resolve") ? 12_000 : 10_000;
  }
  return 30_000; // includes the adapter's `/api/…`
}

/** `wasm.ViewerRequestPath`: the paths a viewer waits on. Background kind sync is not one. */
export function isViewerPath(path: string): boolean {
  return (
    ["/stream/", "/catalog/", "/meta/", "/subtitles/", "/ether/open", "/ether/metadata/", "/ether/subtitles/", "/ether/markers"].some(
      (prefix) => path.startsWith(prefix),
    ) ||
    (path.startsWith("/ether/v1/kinds/") && !isKindSyncPath(path))
  );
}

/**
 * Milliseconds before the deadline in `X-Ether-Deadline`, or `fallbackMs` when it is absent or
 * unreadable. The header is absolute, so a deadline already passed answers 0 and the caller starts
 * nothing.
 */
export function remainingMs(
  headers: Record<string, string> | undefined,
  fallbackMs: number,
  now: () => number = () => Date.now(),
): number {
  const raw = headers?.["x-ether-deadline"];
  if (typeof raw !== "string" || raw.trim() === "") return fallbackMs;
  const deadline = Date.parse(raw);
  if (Number.isNaN(deadline)) return fallbackMs;
  return Math.max(0, deadline - now());
}

/** What one call may spend. */
export interface Budget {
  /** Milliseconds this call may use from now. */
  ms: number;
  /** `Date.now()` past which nothing new should start. */
  deadlineAt: number;
  /** Whether this is a viewer path, where governance can bind before the deadline does. */
  viewer: boolean;
  /** Which limit decided `ms`, for a reason string or a log line. */
  boundBy: "deadline" | "reported-units";
}

/**
 * The deadline part of a budget, with no host call: for a caller that is not a viewer path, or
 * cannot await.
 */
export function deadlineMsFor(path: string, headers: Record<string, string> | undefined, now: () => number = () => Date.now()): number {
  return remainingMs(headers, routeDeadlineMs(path), now);
}

/** The budget for one call. See the module comment for the order the limits are read in. */
export async function budgetFor(
  ctx: { path: string; headers: Record<string, string>; host: Pick<Host, "runtime"> },
  now: () => number = () => Date.now(),
): Promise<Budget> {
  const deadlineMs = deadlineMsFor(ctx.path, ctx.headers, now);
  const viewer = isViewerPath(ctx.path);
  if (!viewer) return { ms: deadlineMs, deadlineAt: now() + deadlineMs, viewer, boundBy: "deadline" };

  // A viewer call's units match its deadline, so with no usable report the deadline is the budget.
  // A report can only make it smaller (an owner ceiling under the route's figure).
  const governanceMs = await reportedGovernanceMs(ctx.host);
  const ms = governanceMs === null ? deadlineMs : Math.min(deadlineMs, governanceMs);
  return {
    ms,
    deadlineAt: now() + ms,
    viewer,
    boundBy: ms === deadlineMs ? "deadline" : "reported-units",
  };
}

/** The governance allowance the host reports for this call, or null when it reports nothing usable. */
async function reportedGovernanceMs(host: Pick<Host, "runtime">): Promise<number | null> {
  try {
    const limits = await host.runtime.limits();
    const deadline = typeof limits.deadline === "string" ? parseDuration(limits.deadline) : null;
    if (deadline === null) return null;
    const units = typeof limits.unitBudget === "number" && limits.unitBudget > 0 ? limits.unitBudget * MS_PER_UNIT : deadline;
    return Math.min(deadline, units);
  } catch {
    return null;
  }
}

/** A Go duration (`"5s"`, `"2h"`, `"1h30m"`, `"500ms"`) in milliseconds, or null. */
export function parseDuration(text: string): number | null {
  const units: Record<string, number> = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000 };
  const parts = [...text.trim().matchAll(/(\d+(?:\.\d+)?)(ms|s|m|h)/g)];
  if (parts.length === 0 || parts.map((part) => part[0]).join("") !== text.trim()) return null;
  return parts.reduce((total, part) => total + Number(part[1]) * units[part[2]!]!, 0);
}

/**
 * How many bytes a playback request may download and still hash, for the budget it has.
 *
 * Half the budget at the slowest throughput measured (1 MB/s from archive.org), leaving the other
 * half for the handshake (up to 1.18 s cold) and the digest. Five seconds, a resolve's deadline when
 * this was measured, give 2.5 MiB (its twelve now give 6 MiB), past the p90 of `no-intro_snes_example` (1.61 MiB) and far past the per-game archives ROM sets
 * ship (medians 11 KiB and 324 KiB).
 */
export function viewerDownloadBytes(budgetMs: number): number {
  if (budgetMs <= 0) return 0;
  return Math.floor((budgetMs / 1000) * 512 * 1024);
}
