// Seats for long background work: a few at once, and a play first.
//
// **Why it was written.** On Ether v0.3.15 every request to a plugin shared a pool of two instances,
// and a request that waited too long for one counted as a crash: Ether dropped the runtime, which
// cancelled every job. Two long job calls at once left nothing for a player, and on the first live
// install that cancelled the very preparation a play was waiting for. Requested upstream as #620.
//
// **Why it stays.** Ether v0.3.16 fixed #620: a wait answers "busy", background calls take one of
// `poolSize − 1` job slots and so always leave an instance for viewers, and this plugin asks for four
// (ADR-0019). What Ether's job slots do not give is an *order*: they are first come, first served.
// The lease decides who goes next, so a play's preparation is not stuck behind an owner's Build or a
// run of maintenance slices.
//
// **Three seats, two for work (ADR-0022).** It was one seat: one long job call at a time (ADR-0017).
// Ether v0.3.16 grants three job slots, and a full Build spent hours on one platform at a time while
// two of them sat idle. Now up to `WORK_SEATS` owner and maintenance calls run at once, and a play's
// preparation may take any free seat up to `SEATS`, so a play never waits behind work: work can fill
// at most two of the three. `SEATS` equals Ether's job slots, so the lease never admits a call Ether
// would then park waiting for a slot.
//
// A job call that finds no seat answers "waiting" at once and asks Ether to call again.
//
// **No compare-and-swap, so every holder writes its own key.** KV is a SQL table with no conditional
// write. A single shared lease record, written and read back, can be won by two calls at once (A
// writes, A reads its own token, B writes, B reads its own token). Here each holder writes
// `lease:v2:held:<holder>`, which nobody else writes, and *then* lists the seats; a holder that finds
// the seats over capacity counting itself deletes its key and waits. Of two calls that both write,
// the later write's listing sees the earlier one, so at least the later backs off: capacity is never
// exceeded. Both may back off, and both then retry within seconds.
//
// **Who goes next is a priority, not a race.** Maintenance runs slice after slice with no gap, so a
// job that only polled would usually find its seat taken again: seen live, an owner's Build waited
// nine minutes behind maintenance and never ran. So a refused job with a priority leaves a claim, and
// no job of equal or lower priority takes a free seat while someone else's claim is fresh. A play's
// preparation comes first (`PRIORITY.play`), then an owner's job (`PRIORITY.owner`), then
// maintenance.

import type { KvService } from "../host.ts";

/** Where each holder's seat lives: one key per holder, so no two calls ever write the same one. */
export const SEAT_PREFIX = "lease:v2:held:";
export const CLAIM_KEY = "lease:v1:claim";

/**
 * Background calls admitted at once: Ether v0.3.16's job slots (`poolSize − 1` with the four
 * instances the manifest asks for, `wasm.go` `jobSlots`). One more and the call would only wait
 * inside Ether, holding nothing, for a slot.
 */
export const SEATS = 3;
/**
 * Of those, how many owner or maintenance calls. Ether runs at most two owner and scheduled jobs per
 * plugin anyway (`ActionJobConcurrency`); keeping work below `SEATS` is what leaves a seat for a play.
 */
export const WORK_SEATS = 2;

/** How long an urgent claim holds off other work: a few of its retries, so a dead claim clears. */
const CLAIM_TTL_MS = 30_000;
/** How long past its expiry a seat's key is kept before anyone sweeps it. */
const STALE_SEAT_MS = 10 * 60_000;

export interface LeaseRecord {
  /** The job route holding it, for a waiting job's progress line. */
  holder: string;
  token: string;
  /** Epoch milliseconds after which the seat counts as abandoned. */
  until: number;
  /** `PRIORITY` of the holder: whether it sits in a work seat or a play's. */
  priority: number;
}

export type LeaseResult =
  | {
      ok: true;
      release: () => Promise<void>;
      /**
       * Push the seat's expiry out by its time-to-live again. A call that runs longer than its
       * lease calls this as it goes; otherwise the lease expires under it, another long job starts
       * beside it, and the seats are over-filled. Seen live on the single lease: a 21-minute
       * LaunchBox pass lost its 20-minute lease, maintenance started, a health check timed out
       * waiting for an instance, and Ether's crash policy cancelled the pass.
       */
      renew: (forMs?: number) => Promise<void>;
    }
  | { ok: false; holder: string; retryInMs: number };

/** How soon a waiting job asks again: soon enough to follow a short slice, never a busy loop. */
const MIN_RETRY_MS = 1_000;
const MAX_RETRY_MS = 15_000;
/** A waiter with a priority asks again sooner: a slice usually releases well before its lease expires. */
const CLAIMED_RETRY_MS = 2_000;

/** Who goes next when a seat frees: higher first. */
export const PRIORITY = {
  /** Maintenance, which runs whenever nothing else wants to. */
  background: 0,
  /** An owner's job: Build, Index, BIOS. */
  owner: 1,
  /** A play's preparation, which a viewer is waiting on. */
  play: 2,
} as const;

interface Claim {
  holder: string;
  at: number;
  priority: number;
}

function readClaim(raw: string | null): Claim | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<Claim>;
    if (typeof parsed.holder !== "string" || typeof parsed.at !== "number" || typeof parsed.priority !== "number") return null;
    return { holder: parsed.holder, at: parsed.at, priority: parsed.priority };
  } catch {
    return null;
  }
}

export interface LeaseOptions {
  /** `PRIORITY.background` when absent. */
  priority?: number;
  now?: () => number;
  /** Seats in all; `SEATS` when absent. */
  seats?: number;
  /** Seats owner and maintenance work may fill; `WORK_SEATS` when absent. 1 is ADR-0017's lease. */
  workSeats?: number;
}

function readSeat(raw: string | null): LeaseRecord | null {
  if (raw === null) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LeaseRecord>;
    if (typeof parsed.holder !== "string" || typeof parsed.token !== "string" || typeof parsed.until !== "number") return null;
    return {
      holder: parsed.holder,
      token: parsed.token,
      until: parsed.until,
      priority: typeof parsed.priority === "number" ? parsed.priority : PRIORITY.background,
    };
  } catch {
    return null;
  }
}

function randomToken(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** A holder's key. Ether caps a key at 256 bytes; a holder is a route and an item id, far shorter. */
export function seatKey(holder: string): string {
  return SEAT_PREFIX + holder.slice(0, 200);
}

/** Every seat that is held and not yet expired. */
export async function heldSeats(kv: KvService, now: number = Date.now()): Promise<LeaseRecord[]> {
  const out: LeaseRecord[] = [];
  for (const key of await kv.list(SEAT_PREFIX)) {
    const seat = readSeat(await kv.get(key));
    if (seat !== null && seat.until > now) out.push(seat);
    // A seat left by a call that was killed is swept once it is long dead, so a play's key per item
    // does not accumulate. Long dead, not just expired: a holder renewing late keeps its key.
    else if (seat === null || now - seat.until > STALE_SEAT_MS) await kv.delete(key);
  }
  return out;
}

/** Whether one more holder of `priority` fits beside `others`. */
function fits(others: readonly LeaseRecord[], priority: number, seats: number, workSeats: number): boolean {
  if (others.length >= seats) return false;
  if (priority >= PRIORITY.play) return true;
  return others.filter((seat) => seat.priority < PRIORITY.play).length < workSeats;
}

/**
 * Take a seat for `holder` for at most `ttlMs`, or learn who holds them.
 *
 * A holder may take its own seat again (a job's next call after one that was killed), so a seat
 * left behind by a cancelled call never blocks the job that left it.
 */
export async function acquireLease(
  kv: KvService,
  holder: string,
  ttlMs: number,
  options: LeaseOptions = {},
): Promise<LeaseResult> {
  const now = options.now ?? Date.now;
  const priority = options.priority ?? PRIORITY.background;
  const seats = options.seats ?? SEATS;
  const workSeats = Math.min(seats, options.workSeats ?? WORK_SEATS);
  const fresh = (claim: Claim | null): claim is Claim => claim !== null && now() - claim.at <= CLAIM_TTL_MS;
  const refuse = async (by: string, retryInMs: number): Promise<LeaseResult> => {
    if (priority > PRIORITY.background) {
      const claim = readClaim(await kv.get(CLAIM_KEY));
      // The first waiter of a priority keeps its place; a higher one goes ahead of it.
      if (!fresh(claim) || claim.holder === holder || priority > claim.priority) {
        await kv.put(CLAIM_KEY, JSON.stringify({ holder, at: now(), priority } satisfies Claim));
      }
    }
    const capped = Math.max(MIN_RETRY_MS, Math.min(priority > PRIORITY.background ? CLAIMED_RETRY_MS : MAX_RETRY_MS, retryInMs));
    return { ok: false, holder: by, retryInMs: capped };
  };
  const blockers = (others: readonly LeaseRecord[]): { names: string; retry: number } => ({
    names: others.map((seat) => seat.holder).join(", ") || "another job",
    retry: others.reduce((soonest, seat) => Math.min(soonest, seat.until - now()), others.length === 0 ? MIN_RETRY_MS : Number.POSITIVE_INFINITY),
  });

  const others = (await heldSeats(kv, now())).filter((seat) => seat.holder !== holder);
  if (!fits(others, priority, seats, workSeats)) {
    const by = blockers(others);
    return await refuse(by.names, by.retry);
  }
  const claim = readClaim(await kv.get(CLAIM_KEY));
  if (fresh(claim) && claim.holder !== holder && claim.priority >= priority) {
    return await refuse(claim.holder, MIN_RETRY_MS);
  }
  const key = seatKey(holder);
  const mine: LeaseRecord = { holder, token: randomToken(), until: now() + ttlMs, priority };
  await kv.put(key, JSON.stringify(mine));
  // Look again, counting the seat just written: two calls that both found room may both have written,
  // and only a listing after the write sees the other. The later writer always sees the earlier.
  const after = (await heldSeats(kv, now())).filter((seat) => seat.holder !== holder);
  if (!fits(after, priority, seats, workSeats)) {
    const held = readSeat(await kv.get(key));
    if (held !== null && held.token === mine.token) await kv.delete(key);
    const by = blockers(after);
    return await refuse(by.names, MIN_RETRY_MS);
  }
  if (claim !== null && claim.holder === holder) await kv.delete(CLAIM_KEY);
  return {
    ok: true,
    release: async () => {
      const held = readSeat(await kv.get(key));
      if (held !== null && held.token === mine.token) await kv.delete(key);
    },
    renew: async (forMs?: number) => {
      const held = readSeat(await kv.get(key));
      if (held === null || held.token !== mine.token) return;
      // `forMs` lets a call that is about to start one long, unsplittable step hold its seat for
      // that long (a dump's conversion), rather than only its usual time-to-live.
      await kv.put(key, JSON.stringify({ ...mine, until: now() + Math.max(ttlMs, forMs ?? 0) } satisfies LeaseRecord));
    },
  };
}

/**
 * Drop every seat and any claim, because the calls that held them are gone.
 *
 * Called when Ether opens a new runtime: it sends `/ether/configure` to every runtime it starts
 * (`Manager.deliverSettings`), and a runtime only starts after the last one closed, which cancels
 * every job (`closeRuntime` → `cancelActionJobs`). Without this, a job cancelled mid-call by an
 * upgrade or a crash left its lease behind, and every other job waited for it to expire: seen
 * live, twenty minutes of "waiting for prepare-item" after a reinstall.
 *
 * The same call also follows an owner's settings save, when the holders may still be running. More
 * calls than there are seats may then overlap once; Ether's own job slots still bound them.
 */
export async function clearLease(kv: KvService): Promise<void> {
  for (const key of await kv.list(SEAT_PREFIX)) await kv.delete(key);
  await kv.delete(CLAIM_KEY);
}
