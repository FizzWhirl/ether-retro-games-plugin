// The bytes of saves, states and screenshots, and the records that name them, when several requests
// write at once (ADR-0118).
//
// A durable ref is its bytes' SHA-256, so two uploads of the same bytes are one blob, and Ether's KV has no
// compare-and-swap. So "nothing names this blob, delete it" could delete the bytes of an upload being
// recorded that moment, and pruning a version could delete the one another device was going back to. Two
// rules close both:
//
//   * **Nothing is deleted on a guess without saying so first.** Whoever does puts a *clearing* key, then
//     looks at what is named, then deletes, then takes the key away ({@link KeptBytes.clearing}).
//   * **A writer looks after it wrote** ({@link KeptBytes.settle}): it waits until the clearings under way are over,
//     and puts back whatever is gone. Either the clearing's look saw the record, and spared it, or it came
//     before the record, and then its key or its finished deletion is there for the writer to see.
//
// Requests only *note* bytes that may no longer be named: those they replaced or removed, and those they
// are about to keep, since a request may die, or be overwritten by another, before its record counts. The
// maintenance job deletes the noted ones still unnamed after {@link NOTE_GRACE_MS}, and any record a request
// that died left naming bytes that are gone ({@link KeptBytes.sweep}).

import { spinWait, type Host } from "../host.ts";
import { keepDurable, type From } from "./durable.ts";
import { isQuotaError, randomHex } from "./record-keys.ts";

/** `<when, in milliseconds>:<random>`, with the refs to look at again. */
const NOTE_PREFIX = "bytes:v1:note:";
/** `<when, in milliseconds>:<random>`: somebody is deleting what a look found unwanted. */
const CLEARING_PREFIX = "bytes:v1:clearing:";

/**
 * How long noted bytes are left. A request that names or overwrites them ends well within half of this
 * (Ether stops an adapter call at 30 s), so afterwards what the records say is final.
 */
export const NOTE_GRACE_MS = 10 * 60 * 1000;

/** How long a clearing goes on starting deletions, by its own clock before each one. */
const CLEARING_WORK_MS = 3_000;

/** When a clearing is over, whether or not its key is gone: the last deletion it started may wait 10 s for Ether's writer. */
const CLEARING_OVER_MS = CLEARING_WORK_MS + 11_000;

/** How far ahead of the clock a clearing may be dated: further, and the clock was set back since. */
const CLOCK_SLACK_MS = 1_000;

/**
 * When a write that waits for clearings gives up, from its start: past what one that died takes, and well inside
 * Ether's 30 s. The usual wait is none at all: a clearing lasts as long as reading the records it looks
 * at, a few milliseconds to prune a slot and under a second to sweep thousands.
 */
const GIVE_UP_MS = CLEARING_OVER_MS + 2_000;

/** How often a writer looks whether a clearing is over. */
const CLEARING_POLL_MS = 5;

/** Every viewer's saves, states and screenshots (`intake/keepsakes.ts`). */
export interface Records {
  /** The keys of the records that name each of these refs; one no record names is left out. */
  naming: (refs: ReadonlySet<string>) => Promise<ReadonlyMap<string, readonly string[]>>;
  /** Remove a record that is nothing without the bytes of `gone`, with what else is kept about it. */
  forget: (key: string, gone: string) => Promise<void>;
}

/** The plugin's KV has no room for another record. */
export class RecordsFull extends Error {}

/** Ether's durable storage did not take the bytes, or no longer has them. The message is what it said. */
export class BytesRefused extends Error {}

const NO_ROOM = "the plugin's storage has no room for another record";

interface Note {
  /** Refs a write was about to name. */
  kept: string[];
  /** Refs a write or a removal stopped naming. */
  dropped: string[];
}

/** A record's key and the refs it names. */
export interface Naming {
  key: string;
  refs: readonly string[];
}

/** One file of a write: new bytes, or the ref of some the record already named. */
export type RecordFile = { name: string; from: From } | { ref: string };

/** A file of a record as written, with its bytes when they can be kept again. */
type Written = { ref: string; name?: string; from?: From };

export class KeptBytes {
  private readonly host: Host;
  readonly records: Records;

  constructor(host: Host, records: Records) {
    this.host = host;
    this.records = records;
  }

  /**
   * Keep a record's files and write it, answering their refs in order. `was` is what the record replaced
   * named. `makeRoom` is asked once, when Ether's quota is full and deleting what was dropped did not help:
   * it answers the refs it stopped naming.
   */
  async write(input: {
    key: string;
    files: readonly RecordFile[];
    record: (refs: readonly string[]) => string;
    was?: readonly string[];
    makeRoom?: () => Promise<readonly string[]>;
  }): Promise<string[]> {
    const giveUpAt = Date.now() + GIVE_UP_MS;
    const note = noteKey();
    const refs: string[] = [];
    // Noted before they are kept: a call that dies in between leaves bytes nothing else knows of.
    const known = input.files.flatMap((file) => ("from" in file && "staged" in file.from ? [`durable:${file.from.staged.sha256}`] : []));
    const noted = await this.note(note, { kept: known, dropped: [] });
    // No room for the note is none for a new record: refused before bytes are kept that nothing would know of.
    if (!noted && input.was === undefined) throw new RecordsFull(NO_ROOM);
    try {
      for (const file of input.files) refs.push("ref" in file ? file.ref : await this.keepMakingRoom(file, input.makeRoom));
      const told: Note = { kept: refs, dropped: (input.was ?? []).filter((ref) => !refs.includes(ref)) };
      if (told.dropped.length > 0 || known.length < refs.length) await this.note(note, told);
      const written = input.files.map((file, at): Written => ({ ...file, ref: refs[at]! }));
      if (await this.store(input.key, input.record(refs), written, giveUpAt, noted ? { key: note, told } : null)) return refs;
      throw new BytesRefused("its bytes were deleted while it was stored, and there is no room to keep them again (quota)");
    } catch (caught) {
      // Whichever of the new and the old the record names now, the other may go.
      await this.note(note, { kept: [], dropped: [...known, ...refs, ...(input.was ?? [])] });
      throw caught;
    }
  }

  /** Write a record naming bytes already kept. False, with nothing changed, when they are gone: the caller has them to {@link write}. */
  async rewrite(key: string, value: string, ref: string): Promise<boolean> {
    return (await this.has(ref)) && (await this.store(key, value, [{ ref }], Date.now() + GIVE_UP_MS));
  }

  /**
   * Put a record and settle it. Unless that succeeds, what was there before is put back: a save answered as
   * refused is not there. `note` gives up its key when there is no other for the record.
   */
  private async store(key: string, value: string, files: readonly Written[], giveUpAt: number, note: { key: string; told: Note } | null = null): Promise<boolean> {
    // Not needed for safety, but giving up here is giving up with nothing stored.
    await this.waitForClearings(giveUpAt);
    const before = await this.host.kv.get(key);
    try {
      await this.record(key, value);
    } catch (caught) {
      if (note === null || !(caught instanceof RecordsFull)) throw caught;
      // The note may hold the last key there was, and a save is worth more than knowing what it replaced.
      await this.host.kv.delete(note.key);
      await this.record(key, value);
      await this.note(note.key, note.told);
    }
    let settled = false;
    try {
      settled = await this.settle(key, value, files, giveUpAt);
    } finally {
      if (!settled && (await this.host.kv.get(key)) === value) await (before === null ? this.host.kv.delete(key) : this.host.kv.put(key, before));
    }
    return settled;
  }

  /** Whether Ether still holds a blob. */
  async has(ref: string): Promise<boolean> {
    try {
      await this.host.cache.read(ref, { offset: 0, length: 1 });
      return true;
    } catch (caught) {
      if (isNotFound(caught)) return false;
      throw caught;
    }
  }

  /** Remove records by `remove`, noting the refs they named. */
  async drop(refs: readonly string[], remove: () => Promise<void>): Promise<void> {
    const told: Note = { kept: [], dropped: [...refs] };
    const noted = await this.note(noteKey(), told);
    await remove();
    // With the plugin's storage full there was no room for the note until the records went.
    if (!noted) await this.note(noteKey(), told);
  }

  /**
   * Look and delete, with every writer waiting on it. `work` looks after the key is there, and asks `may` right
   * before each deletion, whatever it waited for until then: a no is for good. False when the plugin's storage has no room for the key: nothing was done.
   */
  async clearing(work: (may: () => boolean) => Promise<void>): Promise<boolean> {
    const began = Date.now();
    const key = `${CLEARING_PREFIX}${began}:${randomHex("clearing").slice(0, 8)}`;
    try {
      await this.record(key, "1");
    } catch (caught) {
      if (caught instanceof RecordsFull) return false;
      throw caught;
    }
    try {
      await work(() => within(began, CLEARING_WORK_MS));
    } finally {
      await this.host.kv.delete(key);
    }
    return true;
  }

  /**
   * Delete the noted bytes no record names, once their grace is over, and the records that name noted bytes
   * which are gone: a request died before it could put them back, so its client was never told they were
   * stored, and the slot's version before is the newest again. `urgent`, when an upload does not
   * fit, takes those a record stopped naming at once, and `also` these; those a write is about to name
   * keep their grace.
   */
  async sweep({ urgent = false, also = [], now = Date.now() }: { urgent?: boolean; also?: readonly string[]; now?: number } = {}): Promise<void> {
    for (const key of await this.host.kv.list(CLEARING_PREFIX)) if (!isUnderWay(key)) await this.host.kv.delete(key);
    const refs = new Set(also);
    const over = new Map<string, string>();
    const final = new Set<string>();
    for (const key of await this.host.kv.list(NOTE_PREFIX)) {
      const old = timeIn(key) <= now - NOTE_GRACE_MS;
      if (!old && !urgent) break; // Sorted by time.
      const raw = (await this.host.kv.get(key)) ?? "";
      const note = parseNote(raw);
      for (const ref of old ? [...note.kept, ...note.dropped] : note.dropped) refs.add(ref);
      if (!old) continue;
      over.set(key, raw);
      for (const ref of note.kept) final.add(ref);
    }
    if (refs.size === 0 && over.size === 0) return;

    let done = false;
    const work = async (may: () => boolean): Promise<void> => {
      const naming = await this.records.naming(refs);
      for (const ref of refs) {
        const keys = naming.get(ref) ?? [];
        if (keys.length > 0) {
          if (!final.has(ref) || (await this.has(ref))) continue;
          for (const key of keys) {
            if (!may()) return;
            await this.records.forget(key, ref);
          }
          continue;
        }
        if (!may()) return;
        try {
          await this.host.cache.delete(ref);
        } catch (caught) {
          if (!isNotFound(caught)) throw caught;
        }
      }
      done = true;
      for (const key of over.keys()) await this.host.kv.delete(key);
    };
    if (await this.clearing(work)) return;
    // The plugin's storage is full: the oldest note gives up its key for the clearing's.
    const [spare] = over;
    if (spare === undefined) return;
    await this.host.kv.delete(spare[0]);
    try {
      await this.clearing(work);
    } finally {
      if (!done) await this.host.kv.put(spare[0], spare[1]);
    }
  }

  /** Keep a file, deleting what was dropped when Ether's quota is full, then what `makeRoom` drops. */
  private async keepMakingRoom(file: { name: string; from: From }, makeRoom?: () => Promise<readonly string[]>): Promise<string> {
    for (const room of [async (): Promise<readonly string[]> => [], makeRoom, undefined]) {
      try {
        return await keepDurable(this.host, file.name, file.from);
      } catch (caught) {
        if (room === undefined || !isQuotaError(caught)) throw new BytesRefused(messageOf(caught));
        await this.sweep({ urgent: true, also: await room() });
      }
    }
    throw new BytesRefused("not kept"); // Not reached: the last of the three returns or throws.
  }

  /**
   * After a record is written: wait out the clearings under way, then put back what one took. False when its
   * bytes are gone and cannot be kept again. A record another request has since written over is that request's.
   */
  private async settle(key: string, value: string, files: readonly Written[], giveUpAt: number): Promise<boolean> {
    for (;;) {
      await this.waitForClearings(giveUpAt);
      const held = await this.host.kv.get(key);
      if (held !== null && held !== value) return true;
      let whole = held !== null;
      for (const { ref, name, from } of files) {
        if (await this.has(ref)) continue;
        if (name === undefined || from === undefined) return false;
        try {
          await keepDurable(this.host, name, from);
        } catch (caught) {
          if (isQuotaError(caught)) return false;
          throw caught;
        }
        whole = false;
      }
      if (whole) return true;
      if (held === null) await this.record(key, value);
    }
  }

  /** Wait until the clearings under way now are over. One that starts later sees what is stored by now. */
  private async waitForClearings(giveUpAt: number): Promise<void> {
    let waiting = await this.host.kv.list(CLEARING_PREFIX);
    while ((waiting = waiting.filter(isUnderWay)).length > 0) {
      if (Date.now() > giveUpAt) throw new BytesRefused("unused files are being cleared; send it again in a moment");
      spinWait(CLEARING_POLL_MS);
      const held = new Set(await this.host.kv.list(CLEARING_PREFIX));
      waiting = waiting.filter((key) => held.has(key));
    }
  }

  /** Write a note. False when the plugin's storage has no room for it, which never fails what is noted. */
  private async note(key: string, note: Note): Promise<boolean> {
    try {
      await this.record(key, JSON.stringify(note));
      return true;
    } catch (caught) {
      if (caught instanceof RecordsFull) return false;
      throw caught;
    }
  }

  private async record(key: string, value: string): Promise<void> {
    try {
      await this.host.kv.put(key, value);
    } catch (caught) {
      if (isQuotaError(caught)) throw new RecordsFull(NO_ROOM);
      throw caught;
    }
  }
}

function noteKey(): string {
  return `${NOTE_PREFIX}${Date.now()}:${randomHex("note").slice(0, 8)}`;
}

/** Whether a clearing's key still means something: not one that died, nor one from before the clock was set back. */
function isUnderWay(key: string): boolean {
  return within(timeIn(key), CLEARING_OVER_MS);
}

/** Whether `since` is less than `ms` ago, and not in the future. */
function within(since: number, ms: number): boolean {
  const age = Date.now() - since;
  return age > -CLOCK_SLACK_MS && age < ms;
}

/** The time a note's or a clearing's key carries. */
function timeIn(key: string): number {
  return Number(/:(\d+):[^:]*$/.exec(key)?.[1]);
}

function parseNote(raw: string): Note {
  try {
    const value = JSON.parse(raw) as Partial<Note>;
    const refs = (held: unknown): string[] => (Array.isArray(held) ? held.filter((ref): ref is string => typeof ref === "string" && ref.startsWith("durable:")) : []);
    return { kept: refs(value.kept), dropped: refs(value.dropped) };
  } catch {
    return { kept: [], dropped: [] };
  }
}

/** Whether Ether said it has no such blob. */
function isNotFound(caught: unknown): boolean {
  return /not[_ ]found/i.test(messageOf(caught));
}

function messageOf(caught: unknown): string {
  return String((caught as { message?: unknown })?.message ?? caught);
}
