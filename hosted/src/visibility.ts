// The owner's library Rules and the viewer's limits, applied to what the RomM API answers.
//
// Ether lets a frontend adapter ask which of its items the requesting viewer may see
// (`kinds.visible`, ether#615). Without it, a Rule that hid a platform, a region or a game in Ether
// would hide it in the console and nowhere else: Grout would list, open and download it as before.
// [ADR-0025](../../docs/adr/0025-library-rules-reach-the-romm-api.md) is the design; the host
// behaviour relied on is in `docs/upstream/contract.md`.
//
// Three facts about the host shape everything here:
//
//   * **An id Ether does not hold is never in the answer.** `pluginitems.FilterVisibleIDs` selects
//     from the item store, so "not visible" means "hidden by a Rule *or* never published". The
//     index serves platforms that never finished publishing, and 1G1R variants that publish left
//     out on purpose; neither is the owner's Rule. So an id counts as hidden only when it is in the
//     platform's **published record** and absent from the answer.
//   * **500 ids a call, 15 units each.** A whole platform is checked in batches, and the answer is
//     kept for five minutes per viewer and platform, so Grout's sync (platform list, then every page,
//     then the identifiers) pays for one pass rather than one per request.
//   * **Only a viewer call may ask.** Anything else is refused, and then the routes answer
//     unfiltered: Rules are the owner's curation, and failing closed would empty the library, which
//     Grout's identifier purge reads as "delete every game on this device".

import type { Host, KvService } from "./host.ts";
import { KIND_KEY } from "./library.ts";

/** `plugins.MaxKindVisibleIDs`: more in one call is a validation error. */
export const MAX_VISIBLE_IDS = 500;

/**
 * How long one viewer's answer for one platform is reused.
 *
 * Long enough to cover a Grout sync, which reads the platform list and then pages each platform;
 * short enough that a Rule the owner just changed reaches listings within minutes. A single game is
 * asked about directly ({@link Visibility.isHidden}), so a game just hidden is refused at once.
 *
 * **Five minutes, not one.** Measured on a live 186,000-game library (2026-11-22): a pass over every
 * platform is about 2,100 database queries and 2.2 s of a platform list, and each pool instance
 * keeps its own memo, so at one minute a browsing client paid it on most requests after a pause.
 * Rules change rarely; a listing that lags a Rule by up to five minutes is the cheaper trade.
 */
export const VISIBILITY_MEMO_MS = 300_000;

/**
 * Completed passes shared between pool instances, one KV record per viewer (`visibilityKey`).
 *
 * **Why the module memo is not enough.** Ether hands each request the instance that has been idle
 * longest, so a client's requests rotate through every instance in the pool, and each one paid its
 * own pass: measured live, a platform list after a pause cost 2,100 queries and 2.4 s on each
 * instance in turn. A pass one instance finished is written here once its request has answered, and
 * another instance reads it instead of asking again, while it is younger than
 * {@link VISIBILITY_MEMO_MS} and was taken over the same published set.
 *
 * Only small answers are shared: a Rule that hides more than this many of a platform's games is
 * asked for afresh by each instance rather than stored, so a shared record stays small to read.
 */
export const SHARED_HIDDEN_MAX = 2_000;

/** Where one viewer's completed passes are shared. */
export function visibilityKey(viewer: string): string {
  return `vis:v1:${viewer}`;
}

/** One shared pass, as stored. */
interface SharedPass {
  at: number;
  fingerprint: string;
  hidden: string[];
}

/**
 * Time a request must still have to write its passes after answering: an uncontended KV write is a
 * few milliseconds, a contended one waits up to Ether's write gate (`HOST_WRITE_WAIT_MS`).
 */
export const SHARE_WRITE_MARGIN_MS = 11_000;

/** At most this much of a request goes on asking, however long the request may run. */
export const VISIBILITY_BUDGET_CAP_MS = 10_000;

/** What `kinds.visible` answers for one batch: the allowed ids. */
export type VisibleCheck = (ids: string[]) => Promise<readonly string[]>;

/**
 * One viewer's pass over one platform's published ids.
 *
 * `next` is how far the pass got, so a pass the budget cut short continues on the next request
 * instead of starting again. `fingerprint` names the published set it was taken over: a publish
 * that changes the set starts a new pass.
 */
interface Pass {
  at: number;
  fingerprint: string;
  next: number;
  hidden: Set<string>;
}

/**
 * Passes, across requests.
 *
 * Module state, so it lives as long as the pool instance that answered and no longer; a new
 * instance starts empty, which costs a pass and nothing else.
 */
const passes = new Map<string, Pass>();

/** Drop every remembered pass. For tests, and harmless anywhere. */
export function forgetVisibility(): void {
  passes.clear();
}

function fingerprintOf(ids: readonly string[]): string {
  return `${ids.length}:${ids[0] ?? ""}:${ids[ids.length - 1] ?? ""}`;
}

export class Visibility {
  /** Host calls made by this request, so a test can prove what was batched or reused. */
  calls = 0;
  /** Set once the host refuses or fails: the rest of the request answers as if it could not ask. */
  private failed = false;

  /**
   * `viewer` keys the remembered passes, so one viewer's limits never answer for another.
   * `deadlineAt` is when this request stops starting calls.
   */
  private readonly viewer: string;
  private readonly check: VisibleCheck;
  private readonly deadlineAt: number;
  private readonly now: () => number;
  private readonly shared: Pick<KvService, "get" | "put"> | undefined;
  /** The viewer's shared record, read at most once a request; null when absent or unreadable. */
  private sharedRead: Promise<Record<string, SharedPass> | null> | undefined;
  /** Passes this request asked for and finished, to share once it has answered ({@link share}). */
  private readonly finished = new Map<string, Pass>();

  constructor(
    viewer: string,
    check: VisibleCheck,
    deadlineAt: number,
    now: () => number = () => Date.now(),
    shared?: Pick<KvService, "get" | "put">,
  ) {
    this.viewer = viewer;
    this.check = check;
    this.deadlineAt = deadlineAt;
    this.now = now;
    this.shared = shared;
  }

  /**
   * The visibility for one request, or `null` when there is nothing to ask.
   *
   * Nothing to ask means no viewer on the request (not a frontend-adapter call, or a test).
   * `X-Ether-Viewer` is set by Ether's proxy from its own
   * authentication and never copied from the client (`frontendadapter.outboundHeaders`), and the
   * host reads the viewer from its own context, not from this header: the header only decides
   * whether asking is worthwhile and keys the memo.
   */
  static forRequest(
    host: Pick<Host, "kinds"> & Partial<Pick<Host, "kv">>,
    headers: Record<string, string>,
    budgetMs: number,
    now: () => number = () => Date.now(),
  ): Visibility | null {
    const viewer = (headers["x-ether-viewer"] ?? "").trim();
    if (!/^[1-9]\d*$/.test(viewer)) return null;
    const kinds = host.kinds;
    const check: VisibleCheck = async (ids) => {
      const answer: unknown = await kinds.visible(KIND_KEY, ids);
      // The host always answers an array (`KindVisible` turns nil into `[]`). Anything else is a
      // host this was not written against, and reading it as "nothing visible" would hide all.
      if (!Array.isArray(answer)) throw new Error("kinds.visible did not answer a list");
      return answer.filter((id): id is string => typeof id === "string");
    };
    const budget = Math.max(0, Math.min(VISIBILITY_BUDGET_CAP_MS, Math.floor(budgetMs / 2)));
    return new Visibility(viewer, check, now() + budget, now, host.kv);
  }

  private key(slug: string): string {
    return `${this.viewer}\u0000${slug}`;
  }

  /** A remembered pass that is still fresh, or undefined. */
  private fresh(slug: string): Pass | undefined {
    const pass = passes.get(this.key(slug));
    if (pass === undefined) return undefined;
    if (this.now() - pass.at > VISIBILITY_MEMO_MS) {
      passes.delete(this.key(slug));
      return undefined;
    }
    return pass;
  }

  /**
   * Ask about one batch, or `null` when this request can no longer ask.
   *
   * A failure is remembered for the rest of the request: the first refusal is the host saying
   * this call has no viewer, and asking 79 more times would only spend the budget learning it again.
   */
  private async ask(batch: string[]): Promise<Set<string> | null> {
    if (this.failed || this.now() >= this.deadlineAt) return null;
    this.calls += 1;
    try {
      return new Set(await this.check(batch));
    } catch {
      this.failed = true;
      return null;
    }
  }

  /**
   * The ids of a platform's published set that the viewer may not see.
   *
   * `published` is the platform's published record, in its own order. What the budget leaves
   * unchecked counts as visible, for this request; the pass resumes from there on the next.
   */
  async hiddenAmong(slug: string, published: readonly string[]): Promise<Set<string>> {
    const fingerprint = fingerprintOf(published);
    let pass = this.fresh(slug);
    if (pass === undefined || pass.fingerprint !== fingerprint) {
      pass = (await this.fromShared(slug, fingerprint, published.length)) ?? { at: this.now(), fingerprint, next: 0, hidden: new Set() };
      passes.set(this.key(slug), pass);
    }
    let asked = false;
    while (pass.next < published.length) {
      const batch = published.slice(pass.next, pass.next + MAX_VISIBLE_IDS);
      const allowed = await this.ask(batch);
      if (allowed === null) break;
      asked = true;
      for (const id of batch) if (!allowed.has(id)) pass.hidden.add(id);
      pass.next += batch.length;
    }
    if (asked && pass.next >= published.length) this.finished.set(slug, pass);
    return new Set(pass.hidden);
  }

  /** A pass another instance finished over the same published set, still fresh, as a whole pass. */
  private async fromShared(slug: string, fingerprint: string, length: number): Promise<Pass | null> {
    if (this.shared === undefined) return null;
    this.sharedRead ??= this.readShared();
    const record = (await this.sharedRead)?.[slug];
    if (record === undefined || record.fingerprint !== fingerprint) return null;
    if (!(this.now() - record.at <= VISIBILITY_MEMO_MS)) return null;
    return { at: record.at, fingerprint, next: length, hidden: new Set(record.hidden) };
  }

  private async readShared(): Promise<Record<string, SharedPass> | null> {
    try {
      const raw = await this.shared!.get(visibilityKey(this.viewer));
      if (raw === null) return null;
      const parsed = JSON.parse(raw) as unknown;
      return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, SharedPass>) : null;
    } catch {
      return null;
    }
  }

  /**
   * Write the passes this request finished, for the pool's other instances. Called once the answer is
   * built; skipped when nothing was finished, when the request has too little time left for a
   * contended write, or for a pass that hides too much to be worth storing. Stale entries are dropped.
   * Two instances writing at once can lose one's entries; that costs a pass, not a wrong answer.
   */
  async share(deadlineAt: number): Promise<void> {
    if (this.shared === undefined || this.finished.size === 0) return;
    if (deadlineAt - this.now() < SHARE_WRITE_MARGIN_MS) return;
    const now = this.now();
    const record: Record<string, SharedPass> = {};
    for (const [slug, pass] of Object.entries((await (this.sharedRead ??= this.readShared())) ?? {})) {
      if (pass !== null && typeof pass === "object" && now - pass.at <= VISIBILITY_MEMO_MS) record[slug] = pass;
    }
    for (const [slug, pass] of this.finished) {
      if (pass.hidden.size > SHARED_HIDDEN_MAX) continue;
      record[slug] = { at: pass.at, fingerprint: pass.fingerprint, hidden: [...pass.hidden] };
    }
    this.finished.clear();
    try {
      await this.shared.put(visibilityKey(this.viewer), JSON.stringify(record));
    } catch {
      // Sharing is an optimisation: a failed write costs another instance a pass.
    }
  }

  /**
   * Whether one game is hidden from the viewer: one call, not a pass over its platform.
   *
   * `isPublished` is asked only when Ether leaves the id out, because that is the one case where
   * "hidden" and "never published" have to be told apart — and it costs the platform's record.
   */
  async isHidden(slug: string, externalId: string, isPublished: () => Promise<boolean>): Promise<boolean> {
    const pass = this.fresh(slug);
    if (pass?.hidden.has(externalId)) return true;
    const allowed = await this.ask([externalId]);
    if (allowed === null || allowed.has(externalId)) return false;
    return await isPublished();
  }
}
