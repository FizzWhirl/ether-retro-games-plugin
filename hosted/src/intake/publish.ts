// Putting the catalogue into Ether's item store.
//
// Ingest writes the packed tables to KV; this writes the items the console reads.
// They are two representations of one catalogue, so the rules here are about keeping
// them from disagreeing:
//
//   * **Only what changed, in small calls, resumable** (ADR-0027). Each `kinds.upsert` holds
//     Ether's single SQLite writer, and costs least at `UPSERT_BATCH_ITEMS` items, so a publish sends only the items whose hash differs from what Ether was last sent
//     (`published-hashes.ts`). The hashes are saved as the calls succeed, so a publish cut off
//     by its deadline — or by a failure — resumes where it stopped instead of from item one.
//   * **Removals need a record of what we published.** Ether pages its items and
//     cannot filter them (ask C in docs/upstream/hosted-support.md), so "which of
//     mine should no longer be there?" cannot be asked of the store. It is answered
//     from what we wrote last time: the difference between that set and this one is
//     the delete list.
//   * **A platform is published in one order.** Container first, then leaves, because
//     Ether validates `parentId` against what it already holds.
//   * **Only a whole platform is recorded as published.** Half a platform in the
//     record would make the next removal pass delete the other half.

import type { Host, KindItemInput, KindUpsertAnswer } from "../host.ts";
import { refreshCloneList } from "./clone-list.ts";
import { KIND_KEY } from "../library.ts";
import {
  ITEM_SHAPE,
  chdSetHints,
  chdSetSize,
  itemMetadata,
  type ChdSetHints,
  DELETE_BATCH_ITEMS,
  UPSERT_BATCH_ITEMS,
  batchEnd,
  gameItem,
  gameItemId,
  itemHash,
  type KindItem,
} from "./items.ts";
import { PublishedHashes } from "./published-hashes.ts";
import { heldExactly, heldNamed, sourcedGame, sourcesBuiltAt, type NamedSoFar, type SourcedGame } from "./sourced.ts";
import { CHD_SET_PLATFORMS, chdSetPlan, chdSetSource, chdSetsToken, recordChdSet } from "./chd-set.ts";
import { gameMetadata, type GameMetadata } from "../sources/catalogue-metadata.ts";
import type { StoredGame } from "../sources/store.ts";
import {
  chooseOneGameOneRom,
  oneGameOneRomFacts,
  preferEditions,
  preferSourced,
  readable,
  listedOf,
  selectionFingerprint,
  selectionFrom,
  type OneGameOneRom,
  type OneGameOneRomFacts,
} from "./one-game-one-rom.ts";
import { isFirmware } from "./firmware.ts";
import { isListed } from "../sources/release-kinds.ts";
import { BLOB_GAMES_PER_SHARD, type IndexStore } from "../sources/store.ts";
import { cloneListKey, loadCloneGroups } from "../sources/clonelists.ts";
import { BlobStore } from "../sources/blob.ts";
import { LIBRARY_KEY } from "../library.ts";
import { oneGameOneRomSettings, readSettings } from "../settings.ts";
import { coverUrlOf } from "../sources/artwork.ts";
import { decoration, readServices, type MetadataServices } from "../sources/integrations.ts";
import { utf8Decode, utf8Encode } from "../sources/bytes.ts";
import { crc32 } from "../sources/crc32.ts";
import { accountConfigured } from "../sources/archive-account.ts";

/**
 * The selection a platform is published under: the 1G1R fingerprint, marked while the games only
 * En-ROMs supplies (`PlatformMeta.accountOnly`, ADR-0091) are left out for want of an archive.org account.
 * Saving an account changes it, so maintenance republishes the platform with them back in. With 1G1R on,
 * also the set index it consulted (`sourcesBuiltAt`): a new index can change which sibling has a source
 * (`preferSourced`), so a rebuilt one republishes the platform.
 */
export function publishedSelection(selection: string, hidesAccountOnly: boolean, sourcesAt: number | null = null, chdSets: string | null = null): string {
  // @full-only
  const sources = selection.startsWith("on:") ? `:sources=${sourcesAt ?? "none"}` : "";
  // On a platform whose multi-disc games may be published as their CHDs (`chdSetsToken`): a new index,
  // or a CHD found wrong, plans them again.
  const chds = chdSets === null ? "" : `:chd-sets=${chdSets}`;
  return `${hidesAccountOnly ? `${selection}:no-archive-account` : selection}${sources}${chds}`;
  // @end-full
  // @marketplace return selection;
}

/** Where a platform's publish progress lives. */
export function publishKey(slug: string): string {
  return `publish:v1:${slug}`;
}

/**
 * A short value that changes whenever {@link publishKey}'s record is written, so a reader can tell
 * the record is unchanged without reading it (`rememberedRecords`).
 *
 * **Why the record itself is not read to check.** Every browse and search used to read every
 * platform's record to compare it with the copy it had parsed: 4.6 MB a platform list, 3 MB a
 * search, on a live library, every one crossing the guest boundary as a string and parsed again.
 * (Measured on a host that never freed those strings, ether#699, it also grew each viewer instance
 * to a gigabyte within an hour; the reads cost time on any host.)
 *
 * Written after the record and deleted before it, so a reader that finds no revision reads the
 * record, and one that finds the revision it saw last can trust the copy it parsed then. Not under
 * `publish:v1:`, so nothing that lists the publish records mistakes it for one.
 */
export function publishRevKey(slug: string): string {
  return `publish-rev:v1:${slug}`;
}

/** A revision no earlier write of the record had: the time, the count, and a random tail. */
function newRevision(published: { ids: readonly string[] }): string {
  return `${Date.now().toString(36)}.${published.ids.length}.${Math.random().toString(36).slice(2, 10)}`;
}

/** The games of the record a revision was written for, or null when it says none. */
function revisionCount(revision: string | null): number | null {
  const count = /^[^.]+\.(\d+)\./.exec(revision ?? "")?.[1];
  return count === undefined ? null : Number(count);
}

/** What we last published for one platform. */
export interface Published {
  /** Every external id written, so a later pass can work out what is gone. */
  ids: string[];
  /** Ids no longer listed that Ether may still hold: a platform being taken out (`removePlatform`). */
  leaving?: string[];
  /** Games actually published, for the drawer and for `status()`. */
  games: number;
  /**
   * The field keys the items carried, sorted and joined (`ITEM_SHAPE`). A record whose shape does
   * not match is rewritten, which is how a plugin update that declares a new field reaches items
   * whose ids and titles did not move.
   */
  shape?: string;
  /**
   * The 1G1R selection the ids were chosen by, or `off`.
   *
   * Like `shape`, this is a fingerprint rather than data: toggling the setting changes which
   * records are published without moving a single id or title, so without it the "nothing
   * changed" check would skip the only platform the operator just asked to change.
   */
  selection?: string;
  /**
   * Which curated clone list was in force, as the `blob:` reference it was read from.
   *
   * A third fingerprint of the same kind as `shape` and `selection`, and for the same reason: a list
   * arriving changes which records are published while leaving every id, title and timestamp alone.
   * Without it, a platform fetches its list, publishes nothing, and keeps publishing nothing —
   * the list would be cached and never used.
   */
  cloneList?: string;
  /**
   * What the items' decoration was built from (`decoration`: the cover source and the metadata services
   * turned off), or empty when covers were built from a fallback listing or none.
   *
   * A fourth fingerprint of the same kind: moving the image host changes every cover while every id,
   * title and timestamp stays put (ADR-0029). A record without one is not current, so the platform is republished.
   */
  art?: string;
  /**
   * The ingest generation these ids came from.
   *
   * Ids alone cannot tell a rebuild whether anything changed: a DAT revision that
   * only renamed a title keeps every id and every count, so comparing ids would skip
   * the update and leave the console showing the old names forever. `builtAt` moves
   * on every `writePlatform`, so it is the cheapest honest "this is new" signal.
   */
  builtAt: string;
  at: string;
}

export interface PublishResult {
  slug: string;
  /** Items the platform publishes (0 when `unchanged`). */
  items: number;
  /** Items this call actually upserted: the ones whose hash moved, or all of them with no record. */
  written: number;
  /** `kinds.upsert` calls made. */
  batches: number;
  removed: number;
  /** True when the platform was already fully published and nothing was written. */
  unchanged: boolean;
  /**
   * True when the deadline stopped the publish before the platform was whole. Nothing is recorded as
   * published, so the next pass (maintenance phase 1) resumes it, skipping what this one wrote.
   */
  partial: boolean;
  /**
   * The cover fingerprint the platform is recorded with after this call (`Published.art`), when it
   * finished: `decoration` when its covers are current, empty when they still wait on a listing.
   */
  art?: string;
  /**
   * What Ether reported doing with the items this call sent, summed over its calls (ether#646) —
   * present when at least one upsert was made. `unchanged` are
   * items the plugin sent that Ether found identical to what it holds and did not rewrite.
   */
  reported?: UpsertCounts;
}

/** `kinds.upsert`'s per-call report (ether#646). */
export interface UpsertCounts {
  added: number;
  updated: number;
  unchanged: number;
}

/** The counts in a `kinds.upsert` answer (contract.md, "Kinds and playback"). */
export function upsertCounts(answer: KindUpsertAnswer): UpsertCounts {
  return { added: answer.added, updated: answer.updated, unchanged: answer.unchanged };
}

/**
 * One line on what a publish did, for a job's step text.
 *
 * With counts from the host it says how many of the items sent Ether actually rewrote.
 */
export function describePublish(result: PublishResult): string {
  if (result.unchanged) return "already current";
  const reported = result.reported;
  const detail =
    reported === undefined
      ? ""
      : ` (Ether added ${reported.added}, rewrote ${reported.updated}, found ${reported.unchanged} already current)`;
  if (result.partial) return `${result.written} of ${result.items} items written${detail}, the rest resume in maintenance`;
  if (result.written === result.items) return `${result.items} items${detail}`;
  return `${result.items} items, ${result.written} changed${detail}`;
}

export interface PublishOptions {
  /**
   * `Date.now()` past which no further call is started. At least one batch is always sent, so a
   * publish makes progress however little time it is given. Absent means "until done".
   */
  deadlineAt?: number;
}

/**
 * Keep this much in hand at the deadline, beyond the slowest call seen so far, for saving the hashes
 * (one `cache.put` and one `kv.put`, each of which may queue behind Ether's writer).
 */
export const PUBLISH_RESERVE_MS = 2_000;

/** Save the hashes at least this often in a long publish, so a killed call loses little. */
export const PUBLISH_CHECKPOINT_MS = 30_000;

/**
 * When to stop, from what the calls so far have cost.
 *
 * The next call is predicted from the slowest cost per item yet, times its items: Ether's per-item cost
 * swings by two orders of magnitude between a quiet store and a busy one (ADR-0027), so an average would
 * promise time the next call does not have, and a window's last batch is smaller than the rest.
 */
export class PublishClock {
  private slowestPerItem = 0;
  private lastCheckpoint: number;
  private readonly deadlineAt: number | undefined;
  private readonly now: () => number;

  constructor(deadlineAt: number | undefined, now: () => number = Date.now) {
    this.deadlineAt = deadlineAt;
    this.now = now;
    this.lastCheckpoint = now();
  }

  /** A call of `items` items took `ms`. */
  took(ms: number, items: number): void {
    this.slowestPerItem = Math.max(this.slowestPerItem, ms / Math.max(items, 1));
  }

  /** The time a call of `items` items is predicted to take. */
  predict(items: number): number {
    return this.slowestPerItem * items;
  }

  mustStop(items: number): boolean {
    if (this.deadlineAt === undefined) return false;
    return this.now() + this.predict(items) + PUBLISH_RESERVE_MS > this.deadlineAt;
  }

  checkpointDue(): boolean {
    return this.now() - this.lastCheckpoint >= PUBLISH_CHECKPOINT_MS;
  }

  checkpointed(): void {
    this.lastCheckpoint = this.now();
  }
}

export class Publisher {
  private readonly host: Host;
  private readonly store: IndexStore;
  /** The clock calls are timed and the deadline read by; a test's own, to make call costs exact. */
  private readonly now: () => number;

  constructor(host: Host, store: IndexStore, options: { now?: () => number } = {}) {
    this.host = host;
    this.store = store;
    this.now = options.now ?? Date.now;
  }

  /**
   * The operator's 1G1R setting, resolved once per publish.
   *
   * `selectionFrom` takes the raw settings value rather than a parsed one so every way the
   * block can be missing, partial or malformed collapses to "off" in one place.
   */
  private async selection(): Promise<OneGameOneRom> {
    // `oneGameOneRomSettings` builds the block the selector expects from the flat keys the schema
    // declares; the flat settings are a presentation concern and must not leak into the ranking.
    return selectionFrom({ oneGameOneRom: oneGameOneRomSettings(await readSettings(this.host)) });
  }

  private kinds(): NonNullable<Host["kinds"]> {
    const service = this.host.kinds;
    if (!service) {
      throw new Error("the host has no kind item store; this plugin declares a content kind");
    }
    return service;
  }

  /**
   * Publish one platform, resuming where a previous attempt stopped.
   *
   * **In windows, from a plan** (`PublishPlan`). Preparing an item is slow in the guest — measured
   * live, 3DS's 9,389 items took 227 s to load, select, decorate and hash — and preparing the whole
   * platform before writing anything meant a 20 s slice spent minutes there, wrote one batch, and
   * the next slice did it all again. So the selection (1G1R) and the id list are worked out once and
   * stored; each call then prepares and writes the next window of games from a cursor, and only the
   * last window settles removals and the publish record. A plan is rebuilt whenever what it was made
   * from (the games themselves, item shape, selection or clone list) moves.
   */
  async publish(slug: string, options: PublishOptions = {}): Promise<PublishResult> {
    const meta = await this.store.platform(slug);
    if (!meta) throw new Error(`no ingested platform named ${slug}`);
    const prep = new Laps(this.now);
    const shape = ITEM_SHAPE;
    const selection = await this.selection();
    // **No archive.org account, no game only En-ROMs supplies** (ADR-0091): nothing could download it.
    // @full-only
    const hidden = new Set<number>((meta.accountOnly?.length ?? 0) > 0 && !(await accountConfigured(this.host)) ? meta.accountOnly : []);
    // @end-full
    // @marketplace const hidden = new Set<number>();
    const sourcesAt = selection.enabled ? await sourcesBuiltAt(this.host, slug) : null;
    const bySelection = publishedSelection(selectionFingerprint(selection), hidden.size > 0, sourcesAt, await chdSetsToken(this.host, slug));
    // Read only by 1G1R: with it off, a list arriving mid-publish started the pass again for nothing.
    const previous = await this.readPublished(slug);
    // **Its clone list first** (read only by 1G1R), else a platform is chosen without one and again once it
    // arrives: an upgrade that reads new lists would list some 7,800 copies of other games until then.
    if (selection.enabled) await refreshCloneList(this.host, slug, this.now);
    const byCloneList = selection.enabled ? ((await this.host.kv.get(cloneListKey(slug))) ?? "") : "";
    // One chosen with a list is left as it is until there is one again; one never listed does without.
    if (selection.enabled && byCloneList === "" && (previous?.cloneList ?? "") !== "") throw new Error("the list its games are matched up by could not be fetched; left as it is for now");
    // **The metadata services the owner has on** (ADR-0079) are part of the cover fingerprint: a switch
    // moved restarts the pass like a new cover source, and the hashes write only the items it changed.
    // The covers themselves come with the catalogue (ADR-0081), so there is no listing to wait on.
    const services = await readServices(this.host);
    const byArt = decoration(services);
    // **The plan is keyed without the cover source.** Which games are published, and in what order,
    // does not depend on covers; keying on them made a cover-source change rebuild every platform's
    // plan, loading every game in one call (measured: Amiga's 58,761 in 54.7 s, a 20 s slice run to
    // 66 s). A cover change keeps the plan and starts its cursor again.
    //
    // **And by what the games are, not when the catalogue was built**: the index blob's own hash. A new
    // built catalogue moves a platform's metadata far more often than its games (four builds in two days:
    // up to 52 of 82 platforms' metadata, no index), and choosing again cost PlayStation 2 eight minutes to
    // write 4 games. The build is part of the pass, so every item is still compared with what Ether holds.
    const fingerprint = [meta.blob?.ref ?? meta.builtAt, shape, bySelection, byCloneList, hidden.size === 0 ? "" : crc32(utf8Encode([...hidden].join(",")))].join("\n");
    const pass = [meta.builtAt, byArt].join("\n");
    const artCurrent = previous?.art === byArt;
    const hashes = new PublishedHashes(this.host);

    // **What the record already describes is settled before any 1G1R choice.** A new built catalogue adopts
    // every platform again, those it did not change too, and one with no kept choice then spent a call
    // beginning one nothing went on with (live: five platforms, 11 to 16 s each). With 1G1R off, the games are read
    // and compared below.
    if (
      selection.enabled &&
      previous !== null &&
      previous.builtAt === meta.builtAt &&
      previous.shape === shape &&
      previous.selection === bySelection &&
      (previous.cloneList ?? "") === byCloneList &&
      artCurrent &&
      previous.leaving === undefined &&
      (await hashes.has(slug)) &&
      !(await hashes.open(slug))
    ) {
      await this.forgetPlanBuild(slug);
      return { slug, items: 0, written: 0, batches: 0, removed: 0, unchanged: true, partial: false, art: previous.art ?? "" };
    }

    let plan = await this.readPlan(slug, fingerprint);
    /** The choice a finished plan holds, for when what it published is decided again below. */
    let chosen: Pick<PublishPlan, "ids" | "positions"> | null = null;
    // Another build of the same games, or a move to another cover source, restarts a pass.
    if (plan !== null && plan.pass !== pass) {
      plan = { ...plan, pass, at: 0 };
      await this.writePlan(slug, plan);
    } else if (
      plan !== null &&
      plan.at >= plan.ids.length &&
      // While a publish is unfinished its pass is kept: the removals are what is left of it.
      !(await hashes.open(slug)) &&
      (!(await hashes.has(slug)) ||
        (previous !== null &&
          previous.builtAt === meta.builtAt &&
          previous.shape === shape &&
          previous.selection === bySelection &&
          (previous.cloneList ?? "") === byCloneList &&
          sameIds(previous.ids, plan.ids)))
    ) {
      // A finished pass the record already describes, or one with no record of what Ether holds
      // (everything is rewritten): decided from the games as before, so an unchanged platform still
      // answers "nothing to write" without a pass.
      chosen = plan;
      plan = null;
    }
    // **A finished pass the record does not describe yet is kept**: its removals were cut off by time,
    // and the loop below is skipped, so this call goes straight to them and the record. Dropping it
    // started a new pass at 0 every time (measured: 3DS under a new 1G1R choice, 3,887 removals, looped
    // for hours and starved every other platform).
    if (plan === null) {
      // 1G1R is applied here, not at ingest: the record survives and only what the console sees
      // changes, so turning the setting off restores the full set on the next publish.
      let ids: string[];
      let positions: number[] | null;
      let target: StoredGame[] | null = null;
      if (selection.enabled) {
        // **Worked out in pieces across calls** (`planInPieces`): in one call it ran past every
        // deadline, Amiga's 216 s and 3DS's 23 s live, all of it a slice's lease held.
        const made = chosen ?? await this.planInPieces(slug, meta.games, selection, hidden, fingerprint, options.deadlineAt, sourcesAt !== null);
        prep.lap("1g1r");
        if (made === null) {
          console.log(`[publish] ${slug}: choosing one release per game in pieces, ${prep.describe()} so far; the next call goes on`);
          return { slug, items: 0, written: 0, batches: 0, removed: 0, unchanged: false, partial: true, art: previous?.art ?? "" };
        }
        ({ ids, positions } = made);
      } else {
        const stored = await this.store.games(slug, 0, meta.games);
        prep.lap("games");
        // A console's firmware is not one of its games (`firmware.ts`), a kind of release the owner
        // does not list is not one of theirs (ADR-0076), and a game no source of theirs can download is
        // not either.
        const listed = listedOf(selection);
        target = stored.filter((game) => !isFirmware(game.title) && isListed(game.kind, listed) && !hidden.has(game.id));
        ids = target.map((game) => gameItemId(slug, game));
        positions = positionsOf(stored, target);
      }
      // Nothing to write and nothing to remove: a rebuild after no change should not spend hundreds
      // of upserts to say so. `builtAt` catches a revision that renamed a title and changed no id;
      // **`shape`** a plugin update that declares more fields; the cover source a moved image host.
      if (
        previous &&
        previous.builtAt === meta.builtAt &&
        previous.shape === shape &&
        previous.selection === bySelection &&
        (previous.cloneList ?? "") === byCloneList &&
        artCurrent &&
        sameIds(previous.ids, ids) &&
        // A pass towards something else, begun since and given up, left some items as it wanted them.
        !(await hashes.open(slug))
      ) {
        if (!(await hashes.has(slug))) {
          target ??= await this.gamesOfPlan(slug, { fingerprint, pass, ids, positions, at: 0 }, 0, ids.length);
          const prepared = await this.prepareWindow(slug, target, 0, services);
          await this.seedHashes(slug, prepared, shape);
        }
        return { slug, items: 0, written: 0, batches: 0, removed: 0, unchanged: true, partial: false, art: previous.art ?? "" };
      }
      plan = { fingerprint, pass, ids, positions, at: 0 };
      await this.writePlan(slug, plan);
      await this.forgetPlanBuild(slug);
      // The plan is kept, so a call that spent its time choosing leaves the first window to the next.
      if (selection.enabled && options.deadlineAt !== undefined && this.now() + PUBLISH_RESERVE_MS > options.deadlineAt) {
        console.log(`[publish] ${slug}: chose ${ids.length} items to publish, ${prep.describe()}; the next call goes on`);
        return { slug, items: 0, written: 0, batches: 0, removed: 0, unchanged: false, partial: true, art: previous?.art ?? "" };
      }
    }

    const recorded = await hashes.read(slug);
    // The working copy of what Ether holds, updated only after a call that changed it succeeded.
    const holds = new Map<string, string>(recorded ?? []);
    const now = this.now;
    const clock = new PublishClock(options.deadlineAt, now);
    let written = 0;
    let calls = 0;
    /** What Ether reported, summed; `null` until the first upsert answers. */
    let reported: UpsertCounts | null = null;
    /** Something was written since the hashes were last saved. */
    let dirty = false;
    let finished = false;
    let stopped = false;
    try {
      const startedAt = plan.at;
      while (plan.at < plan.ids.length && !stopped) {
        if (written > 0 && clock.mustStop(UPSERT_BATCH_ITEMS)) break;
        // **Unchanged windows stop at the deadline too.** The check above waits for a write, so a
        // call whose windows were all unchanged never stopped: measured live, 3ds prepared 7,000
        // unchanged items in 25-item windows, 150 s into a 20 s slice. One window always runs.
        if (plan.at > startedAt && options.deadlineAt !== undefined && now() + PUBLISH_RESERVE_MS > options.deadlineAt) break;
        const from = plan.at;
        // **A window sized to the time left**, from what preparing a game cost last time: measured
        // live, 500 games took 18 s to prepare, a whole 20 s slice, so the window was never finished.
        const perGame = Number((await this.host.kv.get(planCostKey(slug))) ?? NaN);
        const window = windowFor(options.deadlineAt === undefined ? null : options.deadlineAt - now(), Number.isFinite(perGame) ? perGame : null);
        // Timed with the read: 1G1R's games lie far apart, and reading 205 of C64's took 13.8 s live where
        // preparing them took 1.2 s.
        const began = now();
        const games = await this.gamesOfPlan(slug, plan, from, Math.min(plan.ids.length, from + window));
        prep.lap("read");
        const prepared = await this.prepareWindow(slug, games, from, services);
        prep.lap("prepare");
        const changed: KindItem[] = [];
        const wanted = new Map<string, string>();
        for (const item of prepared) {
          const hash = itemHash(item, shape);
          wanted.set(item.id, hash);
          // **No record means everything is changed**, never nothing: a missing or evicted record
          // falls back to the full publish this module always did.
          if (recorded === null || holds.get(item.id) !== hash) changed.push(item);
        }
        prep.lap("hashes");
        if (games.length > 0) {
          // **One stall does not set the pace.** A window that waited on Ether (measured live: 51.7 s for
          // games the next call prepared at 12 ms each) would otherwise shrink every later window to
          // 25 games, each paying the per-window cost again; the average of the two moves halfway.
          const measured = Math.ceil((now() - began) / games.length);
          const cost = Number.isFinite(perGame) && perGame > 0 ? Math.min(measured, Math.ceil((perGame + measured) / 2)) : measured;
          await Promise.resolve(this.host.kv.put(planCostKey(slug), String(cost))).catch(() => undefined);
        }
        if (changed.length > 0) await hashes.changing(slug, changed.map((item) => item.id));
        for (let at = 0; at < changed.length; ) {
          const end = batchEnd(changed, at, UPSERT_BATCH_ITEMS);
          if (written > 0 && clock.mustStop(end - at)) {
            stopped = true;
            // **Never back to the window's start**: everything before the first unwritten changed
            // item is written or unchanged, so the cursor moves there and the next call goes on.
            const next = changed[at]?.index;
            if (typeof next === "number" && next > plan.at) {
              plan.at = next;
              await this.writePlanAt(slug, plan.at);
            }
            break;
          }
          const group = changed.slice(at, end);
          const began = now();
          // Refused or timed out, a call may still have been carried out: neither the old item nor the new.
          for (const item of group) holds.set(item.id, "");
          const answer = await this.kinds().upsert(KIND_KEY, group as KindItemInput[]);
          const took = now() - began;
          clock.took(took, group.length);
          const counts = upsertCounts(answer);
          const sum: UpsertCounts = reported ?? { added: 0, updated: 0, unchanged: 0 };
          reported = {
            added: sum.added + counts.added,
            updated: sum.updated + counts.updated,
            unchanged: sum.unchanged + counts.unchanged,
          };
          prep.lap("write");
          for (const item of group) holds.set(item.id, wanted.get(item.id)!);
          written += group.length;
          calls += 1;
          dirty = true;
          at = end;
          if (clock.checkpointDue()) {
            await hashes.write(slug, holds, changed.slice(at).map((item) => item.id));
            dirty = false;
            clock.checkpointed();
          }
        }
        // A window is passed only when all of it was written; a cut-off one is prepared again next
        // time, and its written items skipped by their hashes.
        if (!stopped) {
          plan.at = from + games.length;
          await this.writePlanAt(slug, plan.at);
        }
      }
      // Measured live: 20 s maintenance slices spent 156-200 s preparing before one 25-item batch.
      // `write` is Ether's `kinds.upsert` (a 340 s slice once logged nothing, all of it unlapped).
      prep.lap("other");
      if (prep.total() >= 10_000) console.log(`[publish] ${slug}: ${plan.at} of ${plan.ids.length} items through, this call ${prep.describe()}`);

      if (plan.at < plan.ids.length) {
        return {
          slug,
          items: plan.ids.length,
          written,
          batches: calls,
          removed: 0,
          unchanged: false,
          partial: true,
          ...(reported === null ? {} : { reported }),
        };
      }

      // **Removals come from both records.** `previous.ids` is the last whole publish; `holds` also
      // names items a cut-off attempt wrote that the platform no longer wants, which the id list
      // alone would leave in the store for ever.
      const keep = new Set(plan.ids);
      const removals: string[] = [];
      const seen = new Set<string>();
      const consider = (id: string): void => {
        if (!keep.has(id) && !seen.has(id)) {
          seen.add(id);
          removals.push(id);
        }
      };
      for (const id of previous?.ids ?? []) consider(id);
      for (const id of previous?.leaving ?? []) consider(id);
      for (const id of holds.keys()) consider(id);
      let removed = 0;
      // **Deletes go `DELETE_BATCH_ITEMS` at a time**: Ether chunks upserts, but
      // `deleteItemsLocked` is still one transaction a call (contract.md, "Kinds and playback").
      for (let at = 0; at < removals.length; at += DELETE_BATCH_ITEMS) {
        const chunk = removals.slice(at, at + DELETE_BATCH_ITEMS);
        if (at % DELETES_NOTED === 0) await hashes.changing(slug, removals.slice(at, at + DELETES_NOTED));
        if ((written > 0 || removed > 0) && clock.mustStop(chunk.length)) break;
        const began = now();
        for (const id of chunk) holds.set(id, "");
        await this.kinds().delete(KIND_KEY, chunk);
        clock.took(now() - began, chunk.length);
        for (const id of chunk) holds.delete(id);
        removed += chunk.length;
        dirty = true;
        if (clock.checkpointDue()) {
          const noted = at - (at % DELETES_NOTED) + DELETES_NOTED;
          await hashes.write(slug, holds, removals.slice(at + chunk.length, noted));
          dirty = false;
          clock.checkpointed();
        }
      }
      if (removed < removals.length) {
        // **Out of time, not failed.** Nothing is recorded as published, so the next pass comes
        // back; the plan's cursor is at the end, so it goes straight to the removals.
        return {
          slug,
          items: plan.ids.length,
          written,
          batches: calls,
          removed,
          unchanged: false,
          partial: true,
          ...(reported === null ? {} : { reported }),
        };
      }

      // The hashes before the id list: a crash between the two leaves a record that makes the next
      // pass find nothing changed and only write the list.
      await hashes.write(slug, holds);
      finished = true;
      await this.writePublished(slug, {
        ids: [...plan.ids],
        games: plan.ids.length,
        builtAt: meta.builtAt,
        shape,
        selection: bySelection,
        ...(byCloneList === "" ? {} : { cloneList: byCloneList }),
        art: byArt,
        at: new Date().toISOString(),
      });
      await hashes.finish(slug);
      // **Kept, its cursor at the end**, not deleted: the same inputs make the same plan, so the next
      // cover-source change starts this cursor again instead of loading every game to remake it.
      await this.writePlanAt(slug, plan.ids.length);

      return {
        slug,
        items: plan.ids.length,
        written,
        batches: calls,
        removed,
        unchanged: false,
        partial: false,
        art: byArt,
        ...(reported === null ? {} : { reported }),
      };
    } finally {
      // **Whatever was written is recorded, even when a call failed or time ran out**, so the next
      // attempt resumes rather than rewriting the platform from its first item.
      if (!finished && dirty) {
        await hashes.write(slug, holds).catch(() => undefined);
      }
    }
  }

  /** The items for `games`, the platform's games from position `from`: decorated and in order. */
  private async prepareWindow(
    slug: string,
    games: readonly StoredGame[],
    from: number,
    services: MetadataServices,
  ): Promise<KindItem[]> {
    const began = Date.now();
    // Year, genre, description and cover all come from the platform's metadata file (ADR-0081), read
    // once for the window: a shard per 256 games, none for a platform the install built itself.
    const metadata = await gameMetadata(this.host, this.store, games.map((game) => ({ id: game.id, platformSlug: slug })), { strict: true });
    if (Date.now() - began >= 5_000) {
      // Measured 2026-11-23: 25 Dreamcast games took 90 s to prepare, where a whole platform took seconds.
      console.log(`[publish] ${slug}: read the metadata of ${games.length} games in ${Date.now() - began} ms`);
    }
    const chdSets = await this.chdSetsOf(slug, games);
    return games.map((game, at) => {
      const found = metadata.get(game.id);
      // A service turned off decorates nothing (ADR-0079); the catalogue's own data is always on.
      const cover = services.art ? coverUrlOf(slug, found) : undefined;
      return gameItem(slug, game, from + at, itemMetadata(found), cover, describedBy(found), chdSets.get(game.id));
    });
  }

  /**
   * **The multi-disc games of the window published as their discs' CHDs** (`intake/chd-set.ts`), each
   * recorded for the RomM listing before its item is written, and each that is not any more forgotten.
   * Only on `CHD_SET_PLATFORMS`, and the index is read only for a window holding a multi-disc game.
   */
  private async chdSetsOf(slug: string, games: readonly StoredGame[]): Promise<Map<number, ChdSetHints>> {
    const out = new Map<number, ChdSetHints>();
    if (!CHD_SET_PLATFORMS.has(slug)) return out;
    const multi = games.filter((game) => game.parts.length > 1);
    if (multi.length === 0) return out;
    const source = await chdSetSource(this.host, slug);
    for (const game of multi) {
      const plan = source === null ? null : await chdSetPlan(source, game);
      const hints = plan === null ? null : chdSetHints(slug, game, plan);
      if (hints !== null) out.set(game.id, hints);
      await recordChdSet(this.host, slug, game.id, hints === null ? null : { size: chdSetSize(hints) });
    }
    return out;
  }

  /** The plan's games at positions `from` to `end`, read by contiguous runs of the stored order. */
  private async gamesOfPlan(slug: string, plan: PublishPlan, from: number, end: number): Promise<StoredGame[]> {
    if (plan.positions === null) return await this.store.games(slug, from, end - from);
    const wanted = plan.positions.slice(from, end);
    const byPosition = new Map<number, StoredGame>();
    const sorted = [...wanted].sort((a, b) => a - b);
    const began = Date.now();
    let runs = 0;
    // **Near positions are read together.** A read decodes every game of each 256-game shard it
    // touches, and a 1G1R plan's positions have gaps (the hidden releases): read run by run, a 25-game
    // window decoded the same shard about 25 times (measured: Dreamcast, 109 s to read 25 games). A gap
    // shorter than a shard costs less to read through than to read again.
    for (let at = 0; at < sorted.length; ) {
      let last = at;
      while (last + 1 < sorted.length && sorted[last + 1]! - sorted[last]! <= READ_THROUGH_GAP) last += 1;
      const run = await this.store.games(slug, sorted[at]!, sorted[last]! - sorted[at]! + 1);
      runs += 1;
      run.forEach((game, offset) => byPosition.set(sorted[at]! + offset, game));
      at = last + 1;
    }
    if (Date.now() - began >= 5_000) {
      console.log(`[publish] ${slug}: read ${wanted.length} games as ${runs} run(s) from positions ${sorted[0]}–${sorted[sorted.length - 1]} in ${Date.now() - began} ms`);
    }
    return wanted.map((position) => byPosition.get(position)).filter((game): game is StoredGame => game !== undefined);
  }

  private async readPlan(slug: string, fingerprint: string): Promise<PublishPlan | null> {
    try {
      const ref = await this.host.kv.get(planKey(slug));
      if (!ref) return null;
      const parsed = JSON.parse(utf8Decode(await new BlobStore(this.host, LIBRARY_KEY).read(ref))) as Partial<PublishPlan>;
      if (parsed.fingerprint !== fingerprint || !Array.isArray(parsed.ids)) return null;
      const at = Number((await this.host.kv.get(planAtKey(slug))) ?? 0);
      return {
        fingerprint,
        pass: typeof parsed.pass === "string" ? parsed.pass : "",
        ids: parsed.ids.filter((id): id is string => typeof id === "string"),
        positions: Array.isArray(parsed.positions) ? parsed.positions.filter((n): n is number => typeof n === "number") : null,
        at: Number.isFinite(at) && at >= 0 ? at : 0,
      };
    } catch {
      // Evicted or unreadable: made again, from the games.
      return null;
    }
  }

  /** Every id the stored plan names, whatever it was made from; none when it cannot be read. */
  private async planIds(slug: string): Promise<string[]> {
    try {
      const ref = await this.host.kv.get(planKey(slug));
      if (!ref) return [];
      const parsed = JSON.parse(utf8Decode(await new BlobStore(this.host, LIBRARY_KEY).read(ref))) as Partial<PublishPlan>;
      return Array.isArray(parsed.ids) ? parsed.ids.filter((id): id is string => typeof id === "string") : [];
    } catch {
      return [];
    }
  }

  private async writePlan(slug: string, plan: PublishPlan): Promise<void> {
    // **The old plan goes first, its cursor before it**, and a refusal stops the publish: this one writes items the
    // old plan's cursor would later say are as that plan wanted them.
    await this.host.kv.delete(planAtKey(slug));
    await this.host.kv.delete(planKey(slug));
    try {
      const ref = await new BlobStore(this.host, LIBRARY_KEY).putText(`publish-plan-${slug}.json`, JSON.stringify({ fingerprint: plan.fingerprint, pass: plan.pass, ids: plan.ids, positions: plan.positions }));
      await this.host.kv.put(planKey(slug), ref);
      await this.host.kv.put(planAtKey(slug), String(plan.at));
    } catch {
      // Without a stored plan the next call makes it again; this one still publishes from it.
    }
  }

  /**
   * The ids and positions 1G1R keeps, worked out in pieces: `null` when the deadline came first, and
   * the next call goes on from the record (`planBuildKey`).
   *
   * Each call stores one piece: what 1G1R needs of each game it read (`oneGameOneRomFacts`: its keys and
   * rank, the slow part), read `PLAN_STEP` games at a time; once every game has a piece, the choice is
   * made from them (`chooseOneGameOneRom`, the same choice `oneGameOneRom` makes). A step starts only
   * when the slowest one's time would still end it before the deadline, and one always runs. A record made from other
   * inputs (`fingerprint`), or a piece the cache evicted, starts again from the first game.
   */
  private async planInPieces(
    slug: string,
    games: number,
    selection: OneGameOneRom,
    hidden: ReadonlySet<number>,
    fingerprint: string,
    deadlineAt: number | undefined,
    /** The set index is complete and may be asked which releases it holds (`preferSourced`). */
    withSources = false,
  ): Promise<{ ids: string[]; positions: number[] | null } | null> {
    const blobs = new BlobStore(this.host, LIBRARY_KEY);
    let build = await this.readPlanBuild(slug, fingerprint);
    // **The curated clone list** is a supplement, consulted after the DAT's own `cloneOf`; read only while
    // there are games left to read, not again by each call that asks the set index.
    const cloneGroups = build.at < games ? ((await loadCloneGroups(this.host.kv, blobs, slug)) ?? undefined) : undefined;
    const late = (ms: number) => deadlineAt !== undefined && this.now() + ms + PUBLISH_RESERVE_MS > deadlineAt;
    const listed = listedOf(selection);
    // **A step at a time, one piece a call.** The games are read a shard at a time (`PLAN_STEP`), and
    // another step starts only when the slowest so far would still end before the deadline; what the
    // call made is stored as one piece. A fixed 1,000-game piece always ran whole: live, TurboGrafx-CD's
    // 756 disc games took 12.2 s against a 3 s deadline inside a re-import.
    const made: PlanFact[] = [];
    let ended = false;
    let at = build.at;
    let stepMs = 0;
    while (at < games) {
      if (at > build.at && late(stepMs)) break;
      const began = this.now();
      const read = await this.store.games(slug, at, PLAN_STEP - (at % PLAN_STEP));
      if (read.length === 0) {
        ended = true;
        break;
      }
      read.forEach((game, offset) => {
        // A console's firmware is not one of its games (`firmware.ts`), nor a kind of release the owner
        // does not list (ADR-0076), nor a game only an absent account could download (ADR-0091); all left
        // out before 1G1R chooses.
        if (isFirmware(game.title) || !isListed(game.kind, listed) || hidden.has(game.id)) return;
        const fact: PlanFact = [at + offset, gameItemId(slug, game), oneGameOneRomFacts(game, selection, cloneGroups)];
        const asked = withSources ? sourcedGame(game) : null;
        if (asked !== null) fact[3] = asked;
        made.push(fact);
      });
      at += read.length;
      stepMs = Math.max(stepMs, this.now() - began);
    }
    if (at > build.at) {
      build.parts.push(await blobs.putText(`publish-plan-${slug}-piece-${build.parts.length}.json`, JSON.stringify(made)));
      build.at = at;
      await this.host.kv.put(planBuildKey(slug), JSON.stringify(build));
      if ((at < games && !ended) || late(at * CHOICE_MS_PER_GAME)) return null;
    }
    // **The set index's questions left from an earlier call are asked before the facts are read again**:
    // reading them and choosing took most of a call, so a platform with thousands of questions answered a
    // handful a call (Amiga, live). Once all are answered the choice below meets only kept answers, in a
    // call of its own when this one has no time left.
    const pending = withSources ? await this.readSources(slug, fingerprint) : null;
    if (pending !== null) {
      const known = `${pending.step}:${pending.held.size}`;
      if ((await this.askSources(slug, pending, fingerprint, late)) === null) return null;
      // Only after a call that learned something, so one always gets past here however short its deadline.
      // It is kept first: what was learned without a question (a release of several files is never asked about)
      // is not yet stored, and the next call would learn it again and stop here for ever.
      if (known !== `${pending.step}:${pending.held.size}` && late(games * CHOICE_MS_PER_GAME)) {
        await this.writeSources(slug, fingerprint, pending);
        return null;
      }
    }
    const facts: PlanFact[] = [];
    try {
      for (const part of build.parts) for (const fact of JSON.parse(utf8Decode(await blobs.read(part))) as PlanFact[]) facts.push(fact);
    } catch {
      // A piece the cache evicted: the next call starts again from the first game.
      await this.forgetPlanBuild(slug);
      return null;
    }
    const groups = withSources || selection.preferComplete === true ? new Map<number, number[]>() : undefined;
    let kept = chooseOneGameOneRom(
      facts.map((fact) => fact[2].keys),
      (at) => facts[at]![2].disc,
      (at) => facts[at]![2].rank,
      (at) => facts[at]![2].discs,
      (at) => facts[at]![2].fan === true,
      groups,
    );
    /** What the set index says of the releases it was asked about. */
    let held: ReadonlyMap<number, boolean | null> = new Map();
    // An edition alone in its group is asked about too, and a game one holds (`preferEditions`).
    if (groups !== undefined) {
      const inEditions = new Set(kept.flatMap((at) => facts[at]![2].completes ?? []));
      for (const at of kept) {
        const { completes, keys } = facts[at]![2];
        if (!groups.has(at) && (completes !== undefined || keys.some((key) => inEditions.has(key)))) groups.set(at, [at]);
      }
    }
    if (withSources && groups !== undefined && groups.size > 0) {
      const ranks = new Map<number, number[]>();
      const games = new Map<number, SourcedGame>();
      for (const group of groups.values()) {
        for (const at of group) {
          ranks.set(at, facts[at]![2].rank);
          const game = facts[at]![3];
          if (game !== undefined) games.set(at, game);
        }
      }
      const work: SourcesWork = pending !== null ? { ...pending, kept, groups, ranks, games } : { held: new Map(), kept, groups, ranks, games, step: 0, names: null };
      // The choice is work enough for a call with no time left: it is kept, and the next one asks.
      if (pending === null && late(0)) {
        await this.writeSources(slug, fingerprint, work);
        return null;
      }
      const asking = this.now();
      const sourced = await this.askSources(slug, work, fingerprint, late);
      if (sourced === null) return null;
      const before = new Set(kept);
      const swapped = sourced.filter((at) => !before.has(at));
      console.log(
        `[publish] ${slug}: ${swapped.length} of ${groups.size} chosen releases with siblings swapped for one the set index holds (${swapped
          .slice(0, 3)
          .map((at) => facts[at]![1])
          .join(", ")}), ${work.held.size} answered, this call ${this.now() - asking} ms`,
      );
      kept = sourced;
      held = work.held;
    }
    if (selection.preferComplete === true) kept = preferEditions(kept, groups!, (at) => facts[at]![2], (at) => held.get(at) ?? null);
    // An owner who keeps only what they can read loses the games whose best release they cannot.
    const chosen = selection.readableOnly === true ? kept.filter((at) => readable(facts[at]![2].rank)) : kept;
    const positions = chosen.map((at) => facts[at]![0]);
    return {
      ids: chosen.map((at) => facts[at]![1]),
      positions: positions.length === games && positions.every((position, at) => position === at) ? null : positions,
    };
  }

  /**
   * {@link preferSourced} over a plan's groups, **in pieces like the facts themselves**: what is known is
   * kept with the groups, ranks and games it needs (`sourcesKey`, under the plan's fingerprint), a call that
   * reaches its deadline stops and answers null, and the next goes on from what was kept without reading
   * the facts. Checksums first, every group member against one index bucket at a time (`heldExactly`); then
   * names the same way (`heldNamed`), the kept releases still without a copy before their siblings.
   */
  private async askSources(slug: string, work: SourcesWork, fingerprint: string, late: (ms: number) => boolean): Promise<number[] | null> {
    const began = this.now();
    if (work.step !== null) {
      const exact = await heldExactly(this.host, slug, work.games, work.step, () => late(0));
      // No complete index to ask, or a bucket the cache evicted: nothing can be said of any release.
      if (exact === null) work.games.clear();
      for (const at of exact?.held ?? []) work.held.set(at, true);
      work.step = exact?.next ?? null;
      if (work.step !== null || late(0)) {
        await this.writeSources(slug, fingerprint, work);
        console.log(`[publish] ${slug}: ${work.held.size} releases held by checksum so far (${this.now() - began} ms); the next call goes on`);
        return null;
      }
    }
    // **Names a bucket at a time, for every release waiting on them** (`heldNamed`): the kept releases with no
    // copy by checksum first, then the siblings that may replace those still without one. What a round asks
    // is what the choice below meets with no answer yet.
    let learned = false;
    for (;;) {
      if (work.names === null) {
        const asked = new Set<number>();
        const chosen = await preferSourced(work.kept, work.groups, (at) => work.ranks.get(at) ?? [], async (at) => {
          if (!work.held.has(at) && !work.games.has(at)) work.held.set(at, null);
          if (!work.held.has(at)) asked.add(at);
          return work.held.get(at) ?? null;
        });
        if (asked.size === 0) {
          // Kept also when all are answered: a call with no time left for the choice leaves it to the next.
          if (learned) await this.writeSources(slug, fingerprint, work);
          return chosen;
        }
        work.names = { step: 0, asked: [...asked], found: new Map() };
      }
      const { asked, found, step } = work.names;
      const named = await heldNamed(this.host, slug, new Map(asked.map((at) => [at, work.games.get(at)!])), found, step, () => late(0));
      if (named === null || named.next === null) {
        for (const at of asked) work.held.set(at, named === null ? null : (found.get(at)?.held ?? false));
        work.names = null;
        learned = true;
      } else work.names.step = named.next;
      // They go with the plan's pieces once it is made (`forgetPlanBuild`).
      if (work.names !== null || late(0)) {
        await this.writeSources(slug, fingerprint, work);
        console.log(`[publish] ${slug}: asking the set index which releases it holds, ${work.held.size} answered${work.names === null ? "" : `, ${asked.length} being asked by name`} (${this.now() - began} ms); the next call goes on`);
        return null;
      }
    }
  }

  /** What {@link askSources} kept for a plan with this fingerprint (`sourcesKey`), or null. */
  private async readSources(slug: string, fingerprint: string): Promise<SourcesWork | null> {
    try {
      const ref = await this.host.kv.get(sourcesKey(slug));
      if (ref === null || ref === undefined) return null;
      const parsed = JSON.parse(utf8Decode(await new BlobStore(this.host, LIBRARY_KEY).read(ref))) as StoredSources;
      if (parsed.fingerprint !== fingerprint || !Array.isArray(parsed.held) || !Array.isArray(parsed.kept) || !Array.isArray(parsed.games)) return null;
      return {
        held: new Map(parsed.held.map(([at, value]) => [at, value === 2 ? null : value === 1])),
        kept: parsed.kept,
        groups: new Map(parsed.groups),
        ranks: new Map(parsed.ranks),
        games: new Map(parsed.games),
        step: parsed.step,
        names: parsed.names === null || parsed.names === undefined ? null : { ...parsed.names, found: new Map(parsed.names.found) },
      };
    } catch {
      // Unreadable or evicted: asked again.
      return null;
    }
  }

  private async writeSources(slug: string, fingerprint: string, work: SourcesWork): Promise<void> {
    const stored: StoredSources = {
      fingerprint,
      held: [...work.held].map(([at, value]) => [at, value === null ? 2 : value ? 1 : 0]),
      kept: work.kept,
      groups: [...work.groups],
      ranks: [...work.ranks],
      games: [...work.games],
      step: work.step,
      names: work.names === null ? null : { ...work.names, found: [...work.names.found] },
    };
    try {
      const ref = await new BlobStore(this.host, LIBRARY_KEY).putText(`publish-plan-${slug}-sources.json`, JSON.stringify(stored));
      await this.host.kv.put(sourcesKey(slug), ref);
    } catch {
      // Not kept: the next call asks again.
    }
  }

  private async readPlanBuild(slug: string, fingerprint: string): Promise<PlanBuild> {
    try {
      const parsed = JSON.parse((await this.host.kv.get(planBuildKey(slug))) ?? "null") as Partial<PlanBuild> | null;
      if (parsed !== null && parsed.fingerprint === fingerprint && typeof parsed.at === "number" && Array.isArray(parsed.parts)) {
        return { fingerprint, at: parsed.at, parts: parsed.parts.filter((part): part is string => typeof part === "string") };
      }
    } catch {
      // Unreadable: start again.
    }
    return { fingerprint, at: 0, parts: [] };
  }

  private async forgetPlanBuild(slug: string): Promise<void> {
    await Promise.resolve(this.host.kv.delete(planBuildKey(slug))).catch(() => undefined);
    await Promise.resolve(this.host.kv.delete(sourcesKey(slug))).catch(() => undefined);
  }

  private async writePlanAt(slug: string, at: number): Promise<void> {
    await Promise.resolve(this.host.kv.put(planAtKey(slug), String(at))).catch(() => undefined);
  }


  /**
   * Record the hashes of a platform the short-circuit just found current, when it has none.
   *
   * **The cheap way to the first record after an upgrade.** The short-circuit already asserts that
   * Ether holds exactly this platform's items as of this generation, field set, selection and clone
   * list — that is why it writes nothing — so recording their hashes asserts nothing new. It costs
   * one `cache.put` and one `kv.put`, against a full rewrite on the next ingest otherwise.
   *
   * The assertion is only as good as the short-circuit's: decoration (covers, descriptions,
   * OpenVGDB) that changed since the last real write is not in its fingerprint, and an item whose
   * decoration moved is then recorded as current. ADR-0027 accepts that; the next change to the
   * item itself rewrites it.
   */
  private async seedHashes(slug: string, desired: readonly KindItem[], shape: string): Promise<void> {
    const hashes = new PublishedHashes(this.host);
    try {
      if (await hashes.has(slug)) return;
      const seeded = new Map<string, string>();
      for (const item of desired) seeded.set(item.id, itemHash(item, shape));
      await hashes.write(slug, seeded);
    } catch {
      // A seed is an optimisation for the next publish; failing to write it costs that publish only.
    }
  }

  private async readPublished(slug: string): Promise<Published | null> {
    try {
      const parsed = (await readPublishedParsed(this.host, slug)) as Partial<Published> | null;
      if (parsed === null || !Array.isArray(parsed.ids)) return null;
      return {
        ids: parsed.ids.filter((id): id is string => typeof id === "string"),
        ...(Array.isArray(parsed.leaving) ? { leaving: parsed.leaving.filter((id): id is string => typeof id === "string") } : {}),
        games: typeof parsed.games === "number" ? parsed.games : 0,
        builtAt: typeof parsed.builtAt === "string" ? parsed.builtAt : "",
        ...(typeof parsed.cloneList === "string" ? { cloneList: parsed.cloneList } : {}),
        // **Reconstituted explicitly, like every other field.** A record that is read back with
        // `shape` dropped compares `undefined` against a real shape for ever, so every rebuild
        // re-publishes 126k items — the opposite failure to the one this field exists to fix.
        ...(typeof parsed.shape === "string" ? { shape: parsed.shape } : {}),
        // Reconstituted explicitly for the same reason as `shape`: a dropped field compares
        // `undefined` for ever and makes every rebuild rewrite everything.
        ...(typeof parsed.selection === "string" ? { selection: parsed.selection } : {}),
        ...(typeof parsed.art === "string" ? { art: parsed.art } : {}),
        at: typeof parsed.at === "string" ? parsed.at : "",
      };
    } catch {
      // An unreadable record means we cannot prove what is stored, so the next pass
      // re-publishes rather than deleting items it cannot account for.
      return null;
    }
  }

  private async writePublished(slug: string, published: Published): Promise<void> {
    // Revision out first: a reader between these writes finds none and reads the record itself.
    await this.host.kv.delete(publishRevKey(slug));
    await this.host.kv.put(publishKey(slug), JSON.stringify(published));
    await this.host.kv.put(publishRevKey(slug), newRevision(published));
  }

  /** Whether Ether may hold games of a platform: its record, or what a first publish cut off part-way left. */
  async mayHoldGames(slug: string): Promise<boolean> {
    if ((await this.host.kv.get(publishKey(slug))) !== null || (await new PublishedHashes(this.host).has(slug)) || (await new PublishedHashes(this.host).open(slug))) return true;
    // A publish destroyed before it stored its hashes leaves only the plan it was writing from.
    return (await this.host.kv.get(planKey(slug))) !== null;
  }

  /**
   * Take a platform the owner left out out of Ether, and how many games went. Stopped by the deadline or
   * destroyed part-way, {@link mayHoldGames} still says yes and the next call goes on.
   *
   * **The record says first what is leaving, and nothing else is believed after**: no hash and no plan. A
   * platform put back before its removal ends is then written whole. While they were kept, every game already
   * deleted read as published, and the platform stayed short of them for good.
   */
  async removePlatform(slug: string, deadlineAt?: number): Promise<number> {
    const previous = await this.readPublished(slug);
    const hashes = new PublishedHashes(this.host);
    // Also what a cut-off publish wrote and never listed: by its hashes, or by its plan.
    const ids = new Set<string>([...(previous?.ids ?? []), ...(previous?.leaving ?? [])]);
    for (const id of (await hashes.read(slug))?.keys() ?? []) ids.add(id);
    for (const id of await this.planIds(slug)) ids.add(id);
    const leaving = [...ids];
    const note = async (from: number): Promise<void> =>
      await this.writePublished(slug, { ids: [], leaving: leaving.slice(from), games: 0, builtAt: "", at: new Date().toISOString() });
    if (leaving.length > 0) await note(0);
    await hashes.clear(slug);
    await this.forgetPlanBuild(slug);
    for (const key of [planCostKey(slug), planAtKey(slug), planKey(slug)]) await this.host.kv.delete(key);
    const clock = new PublishClock(deadlineAt, this.now);
    for (let at = 0; at < leaving.length; at += DELETE_BATCH_ITEMS) {
      const chunk = leaving.slice(at, at + DELETE_BATCH_ITEMS);
      if (at > 0 && clock.mustStop(chunk.length)) {
        await note(at);
        return at;
      }
      const began = this.now();
      await this.kinds().delete(KIND_KEY, chunk);
      clock.took(this.now() - began, chunk.length);
    }
    await this.host.kv.delete(publishRevKey(slug));
    await this.host.kv.delete(publishKey(slug));
    return leaving.length;
  }

  /** How many ingested platforms have been published, and the games each lists. */
  async status(): Promise<{ published: number; total: number; games: number; listed: Record<string, number> }> {
    const slugs = Object.keys((await this.store.meta()).platforms);
    let published = 0;
    let games = 0;
    const listed: Record<string, number> = {};
    for (const slug of slugs) {
      // The count in the record's revision: the records hold every id, and reading them all took more
      // than the 2 s Ether gives a page, so the Game catalogue page failed on a fresh instance.
      const count = revisionCount(await this.host.kv.get(publishRevKey(slug))) ?? (await this.readPublished(slug))?.games;
      if (count === undefined) continue;
      published += 1;
      games += count;
      listed[slug] = count;
    }
    return { published, total: slugs.length, games, listed };
  }

}

/** A game's description on its published item: LaunchBox's, which ships in the catalogue (ADR-0081). */
function describedBy(metadata: GameMetadata | undefined): string | undefined {
  // LaunchBox's text first, IGDB's where LaunchBox has none.
  for (const summary of [metadata?.launchbox?.summary, metadata?.igdb?.summary]) {
    if (summary !== undefined && summary !== "") return summary;
  }
  return undefined;
}

/** Same ids in the same order — the cheap test for "nothing to do". */
function sameIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((id, index) => id === right[index]);
}

/**
 * The external ids a platform was last published with, or **`null` when it has never
 * published**.
 *
 * `null` and `[]` are different answers and conflating them is how a whole platform gets
 * hidden: `null` means "this platform's published set is unknown, show everything", while
 * `[]` means "it published nothing, show nothing". A platform whose publish was killed
 * mid-way — `snes` on a live install, cancelled by a 30 s adapter deadline — has items in
 * Ether's store and no record here, so it must read as unknown rather than as empty.
 */
export async function publishedRecord(host: Host, slug: string): Promise<string[] | null> {
  const parsed = await readPublishedParsed(host, slug);
  // A removal cut off part-way lists nothing, which is not what the platform has once it is put back.
  if (parsed === null || !Array.isArray(parsed.ids) || parsed.leaving !== undefined) return null;
  return parsed.ids.filter((id): id is string => typeof id === "string");
}

/** Parsed publish records this instance read, by slug, with the revision each was read under. */
const publishedMemo = new Map<string, { rev: string; parsed: Record<string, unknown> }>();

/**
 * A platform's publish record, parsed, or null when there is none or it is unreadable.
 *
 * **Reused while its revision (`publishRevKey`) is unchanged.** The records hold every published id
 * (4.3 MB for 73 platforms, 1.4 MB the largest), and each maintenance slice read all of them twice
 * (platform state, then the status count): about 9 s a slice. The revision is read first, so a
 * write between the two reads leaves a revision this instance has not seen and the record is read.
 */
export async function readPublishedParsed(host: Host, slug: string): Promise<Record<string, unknown> | null> {
  let rev: string | null = null;
  try {
    rev = await host.kv.get(publishRevKey(slug));
  } catch {
    rev = null;
  }
  const held = publishedMemo.get(slug);
  if (rev !== null && held !== undefined && held.rev === rev) return held.parsed;
  const raw = await host.kv.get(publishKey(slug));
  if (raw === null) {
    publishedMemo.delete(slug);
    return null;
  }
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    if (rev !== null) publishedMemo.set(slug, { rev, parsed: record });
    return record;
  } catch {
    return null;
  }
}

/** For tests: forget every publish record this instance read. */
export function clearPublishedMemo(): void {
  publishedMemo.clear();
}

/**
 * The external ids a platform was last published with, or an empty list.
 *
 * Exported for the adapter's `/api/roms/identifiers`, which needs "what the client should
 * have" rather than "what the store holds": those differ when 1G1R is on, and the client
 * compares against what it holds to decide what to remove. Reading the published records is
 * one KV read per platform, where paging the catalogue would be a page request per 500 games.
 */
export async function publishedIds(host: Host, slug: string): Promise<string[]> {
  return (await publishedRecord(host, slug)) ?? [];
}

/** Time spent per step, for a log line when preparing a platform is slow. */
class Laps {
  private readonly now: () => number;
  private readonly start: number;
  private at: number;
  private readonly steps: Array<[string, number]> = [];
  constructor(now: () => number) {
    this.now = now;
    this.start = now();
    this.at = this.start;
  }
  lap(name: string): void {
    const t = this.now();
    this.steps.push([name, t - this.at]);
    this.at = t;
  }
  total(): number {
    return this.at - this.start;
  }
  /**
   * The steps summed by name, then each over 200 ms. Summed because the writes are one lap per
   * batch: dozens of 100 ms upserts were each dropped, and with them most of where a call went.
   */
  describe(): string {
    const summed = new Map<string, number>();
    for (const [name, ms] of this.steps) summed.set(name, (summed.get(name) ?? 0) + ms);
    return `${(this.total() / 1000).toFixed(1)} s (${[...summed].filter(([, ms]) => ms >= 200).map(([name, ms]) => `${name} ${(ms / 1000).toFixed(1)} s`).join(", ")})`;
  }
}

/** The widest gap between a plan's positions that one read spans rather than splitting (`gamesOfPlan`). */
export const READ_THROUGH_GAP = 256;

/** Games prepared and written per window of a plan (`Publisher.publish`). */
export const PUBLISH_WINDOW = 63 * UPSERT_BATCH_ITEMS;

/** What a platform's publish is working through: made once, then walked a window at a time. */
interface PublishPlan {
  /** What it was made from; a plan whose inputs moved is made again. */
  fingerprint: string;
  /** The build and cover source its pass is writing; another one restarts the pass over the same plan. */
  pass: string;
  /** The published items' ids, in order. */
  ids: string[];
  /** Each item's position in the stored games, or null when every stored game is published in order. */
  positions: number[] | null;
  /** The next position to prepare, kept in its own small KV record. */
  at: number;
}

export function planKey(slug: string): string {
  return `pubplan:v1:${slug}`;
}

/**
 * What {@link Publisher.askSources} needs between calls: the answers so far, and the plan's kept releases,
 * groups, and each group member's rank and file, so a call asks without reading the facts.
 */
interface SourcesWork {
  held: Map<number, boolean | null>;
  kept: number[];
  groups: Map<number, number[]>;
  ranks: Map<number, number[]>;
  /** The one-file group members, as they are asked about. */
  games: Map<number, SourcedGame>;
  /** The next checksum bucket to read (`heldExactly`), or null once all are. */
  step: number | null;
  /** The releases being asked about by name, what was found so far and the next bucket to read (`heldNamed`). */
  names: { step: number; asked: number[]; found: NamedSoFar<number> } | null;
}

/**
 * What choosing from every game's facts takes for each, which cannot stop half way: 2.5 s for C64's
 * 91,718 games in Ether's QuickJS, and about three times that live. A call that has done other work leaves
 * the choice to the next when it might not fit.
 */
const CHOICE_MS_PER_GAME = 0.1;

/** How many deletes are noted at once before they are made (`PublishedHashes.changing`): whole delete calls. */
const DELETES_NOTED = 20 * DELETE_BATCH_ITEMS;

/** {@link SourcesWork} as stored: an answer is 1 held, 0 not, 2 cannot say. */
interface StoredSources {
  fingerprint: string;
  held: Array<[number, 0 | 1 | 2]>;
  kept: number[];
  groups: Array<[number, number[]]>;
  ranks: Array<[number, number[]]>;
  games: Array<[number, SourcedGame]>;
  step: number | null;
  names: { step: number; asked: number[]; found: Array<[number, { place: number; held: boolean }]> } | null;
}

/** The set index's answers for a plan being finished in pieces (`askSources`): a cache blob's ref. */
function sourcesKey(slug: string): string {
  return `pubplan:v2:${slug}:sources`;
}

/** A plan being worked out in pieces ({@link PlanBuild}). */
function planBuildKey(slug: string): string {
  return `pubplan:v2:${slug}:build`;
}

/** How far a plan's 1G1R has got, and the pieces done so far (cache blobs of {@link PlanFact}). */
interface PlanBuild {
  fingerprint: string;
  /** The next stored game to read. */
  at: number;
  parts: string[];
}

/**
 * One game in a plan piece: its position in the stored games, its item id, what 1G1R needs of it, and, for
 * a one-file game of a plan that asks the set index, its file.
 */
type PlanFact = [number, string, OneGameOneRomFacts, SourcedGame?];

/**
 * Games read in one step of a plan's 1G1R: one shard of the platform's blob, so a step decodes nothing it
 * does not use. Measured in Ether's QuickJS at about 1.3 ms a game (3DS), 16 ms live for TurboGrafx-CD's
 * disc games: from 0.3 s to 4 s a step.
 */
const PLAN_STEP = BLOB_GAMES_PER_SHARD;

function planAtKey(slug: string): string {
  return `pubplan:v1:${slug}:at`;
}

/** What reading and preparing one game last cost on this platform, in ms. */
function planCostKey(slug: string): string {
  return `pubplan:v1:${slug}:ms`;
}

/** The fewest games a window prepares: fewer would pay the per-window reads for too little. */
const MIN_WINDOW = 3 * UPSERT_BATCH_ITEMS;

/**
 * Games to prepare in the next window: half of the time left at the measured cost per game, between
 * {@link MIN_WINDOW} and {@link PUBLISH_WINDOW}. With no deadline, the whole window; with one and
 * nothing measured yet, the smallest, which measures it: C64's first window was 500 games whatever the time
 * left, and took 23 s at the end of a call that had 5 s (live, 2026-12-23). Whole calls of
 * {@link UPSERT_BATCH_ITEMS}: a game sent alone costs over three times one sent in a full call (ADR-0027).
 */
export function windowFor(leftMs: number | null, perGameMs: number | null): number {
  if (leftMs === null) return PUBLISH_WINDOW;
  if (perGameMs === null) return MIN_WINDOW;
  if (perGameMs <= 0) return PUBLISH_WINDOW; // measured, at under a millisecond
  return Math.max(MIN_WINDOW, Math.min(PUBLISH_WINDOW, Math.floor(leftMs / 2 / perGameMs / UPSERT_BATCH_ITEMS) * UPSERT_BATCH_ITEMS));
}

/** Where each selected game sits in the stored list; null when the selection is the whole list in order. */
function positionsOf(stored: readonly StoredGame[], target: readonly StoredGame[]): number[] | null {
  if (target.length === stored.length && target.every((game, at) => game === stored[at])) return null;
  const at = new Map<StoredGame, number>();
  stored.forEach((game, position) => at.set(game, position));
  return target.map((game) => at.get(game) ?? -1).filter((position) => position >= 0);
}
