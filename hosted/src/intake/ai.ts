// The owner's language model in maintenance: how much routine work may spend, and when to wait (ADR-0036).
//
// Ether refuses `ai.complete` on every viewer and adapter path but a declared search route
// (ADR-0038's `/api/roms` requests), so routine model work runs only in the maintenance job. The only
// routine work left is the themed collections (`ai-collections.ts`), each theme asked
// once a month. Asking about games catalogue-wide (box art the matcher missed, other names for
// Japanese titles) was removed on 2026-11-30: it scaled with the ~190,000 games in the sets rather
// than with anyone's use, and spent the owner's provider balance.
//
// Every routine call is counted against the owner's daily limit (`aiCallsPerDay`). Asking old lists again
// is spread across the day; a list not filled yet is asked for at once. A provider that fails is waited on, a quarter hour doubling to six hours.

import type { Host } from "../host.ts";

/** Until when (ms) the model is not asked again after a failure or an unusable answer. */
export const AI_WAIT_KEY = "ai:wait";

/** The first wait after a failure or an unusable answer. */
export const AI_UNANSWERED_WAIT_MS = 15 * 60 * 1000;

/** Failures in a row (`unavailable`, `rate_limited`, a timeout, no usable answer), for the back-off. */
export const AI_FAILS_KEY = "ai:fails";

/** The longest back-off while the provider keeps failing. */
export const AI_FAIL_WAIT_MAX_MS = 6 * 60 * 60 * 1000;

/** Routine calls made today: `{day, calls, last}`, `day` the UTC date and `last` the latest call (ms). */
export const AI_SPENT_KEY = "ai:spent:v1";
const DAY_MS = 24 * 60 * 60 * 1000;

interface Spent {
  day: string;
  calls: number;
  last: number;
}

async function readSpent(host: Host, now: number): Promise<Spent> {
  const day = new Date(now).toISOString().slice(0, 10);
  try {
    const parsed = JSON.parse((await host.kv.get(AI_SPENT_KEY)) ?? "null") as Partial<Spent> | null;
    const last = typeof parsed?.last === "number" ? parsed.last : 0;
    return parsed?.day === day && typeof parsed.calls === "number" ? { day, calls: parsed.calls, last } : { day, calls: 0, last };
  } catch {
    return { day, calls: 0, last: 0 };
  }
}

/**
 * Whether routine work may call the model now: not waiting after a failure, under the owner's daily
 * limit (`aiCallsPerDay`). `"spaced"` when it may, but the last call was less than `24 h / limit` ago:
 * enough for a list someone is waiting for, not for one that is only a month old. Without the limit, routine
 * work called the model on every slice, at Ether's 20 a minute (measured live, 2026-11-30).
 */
export async function aiBudget(host: Host, limit: number, now: number = Date.now()): Promise<"open" | "spaced" | "closed"> {
  if (limit <= 0) return "closed";
  const waitUntil = Number((await host.kv.get(AI_WAIT_KEY)) ?? NaN);
  if (Number.isFinite(waitUntil) && now < waitUntil) return "closed";
  const spent = await readSpent(host, now);
  if (spent.calls >= limit) return "closed";
  return now - spent.last >= DAY_MS / limit ? "open" : "spaced";
}

/** Today's routine calls, for the progress line. */
export async function aiCallsToday(host: Host, now: number = Date.now()): Promise<number> {
  return (await readSpent(host, now)).calls;
}

/** Whether a completion failed because Ether has no language model set up, or it is off (`not_configured`). */
export function noModel(caught: unknown): boolean {
  return (caught as { code?: unknown } | null)?.code === "not_configured";
}

/**
 * `host` with its completion counted against the day's budget: every attempt counts, an answer or
 * not, since a timed-out call may still have been charged. Only a call Ether made to no model at all
 * is taken back: a model added later the same day found the day's calls used up. Routine callers are given this host; a
 * viewer's search is not.
 */
export function countedHost(host: Host, now: () => number = Date.now): Host {
  const service = host.ai;
  if (service === undefined) return host;
  const ai = {
    ...service,
    complete: async (request: Parameters<typeof service.complete>[0]) => {
      const spent = await readSpent(host, now());
      await host.kv.put(AI_SPENT_KEY, JSON.stringify({ day: spent.day, calls: spent.calls + 1, last: now() } satisfies Spent));
      try {
        return await service.complete(request);
      } catch (caught) {
        if (noModel(caught)) await host.kv.put(AI_SPENT_KEY, JSON.stringify(spent));
        throw caught;
      }
    },
  };
  return Object.create(host, { ai: { value: ai, enumerable: true } }) as Host;
}

/**
 * Wait after a failure: a quarter hour, doubling to six hours while failures continue. Measured live
 * (2026-11-30): with the provider's quota used up, every call came back `402 Insufficient
 * Balance` as `unavailable`, and with no wait it was asked again on every slice. Returns the wait.
 */
export async function aiBackOff(host: Host, now: number): Promise<number> {
  const fails = (Number.parseInt((await host.kv.get(AI_FAILS_KEY)) ?? "", 10) || 0) + 1;
  const wait = Math.min(AI_FAIL_WAIT_MAX_MS, AI_UNANSWERED_WAIT_MS * 2 ** (fails - 1));
  await host.kv.put(AI_FAILS_KEY, String(fails));
  await host.kv.put(AI_WAIT_KEY, String(now + wait));
  return wait;
}

/**
 * Ether has no language model: look again in a quarter hour, every time. It costs one refused host call, and
 * a model the owner adds fills its shelves minutes later rather than after a back-off grown to six hours.
 */
export async function aiAbsent(host: Host, now: number): Promise<void> {
  await host.kv.delete(AI_FAILS_KEY);
  await host.kv.put(AI_WAIT_KEY, String(now + AI_UNANSWERED_WAIT_MS));
}

/** An answer came: the next failure waits a quarter hour again. */
export async function aiAnswered(host: Host): Promise<void> {
  await host.kv.delete(AI_FAILS_KEY);
}
