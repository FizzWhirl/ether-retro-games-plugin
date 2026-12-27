// The maintenance slice's scheduler: one ordered list of phases (`maintain`, ADR-0022, ADR-0023,
// ADR-0035), each run in turn with a budget the scheduler works out, and whether the slice did work.
//
// A phase says what it is (a name for the slice's timings), what it holds back for itself from the
// phases before it (`holdsMs`: publishing keeps its first window), what share of the slice its pieces
// may run to, and whether its outcome is work (`run` answers). The scheduler gives each phase the
// time the phases still ahead of it need kept free, so no phase writes that sum by hand.
//
// "Did work" is what makes the job run the next slice at once (ADR-0036 amendment): a slice that did
// none ends the job until the next tick. Which outcomes count is each phase's own choice.

/** One step of a maintenance slice. */
export interface Phase {
  /** The step's name in the slice's timings (`reportOverrun`). */
  name: string;
  /**
   * What this phase needs kept free by the phases before it, so it can still start when they end:
   * publishing's first window, which always runs once started (ADR-0035).
   */
  holdsMs?: number | (() => number);
  /** The most of the slice this phase's pieces may run to, as a fraction (a half for the maps). */
  share?: number;
  /**
   * Phases of one family (the three maps) share one `share`, counted from the first of them to start,
   * and only the first piece the family runs in a slice is guaranteed its minimum (ADR-0035 amendment of
   * 2026-12-05, docs/audits/2026-12-05-maintenance-overruns.md): each map phase used to have its own half
   * and its own guaranteed piece, so two of them took the whole slice and no import started.
   */
  family?: string;
  /**
   * Whether this phase takes its turn ahead of what the later phases hold, read as it starts: only the
   * slice's tail is kept free, and a later phase with a hold waits for the next slice if this one leaves
   * it too little. The set index's alternate slices (2026-12-18): keeping publishing's window free left
   * the early index under its estimate in every slice, so while a large platform published and
   * re-imported, 26 set indexes waited for hours.
   */
  aheadOfHolds?: () => boolean;
  /** Runs the phase; true when what it did counts as work for the job. */
  run(budget: PhaseBudget): Promise<boolean>;
}

/** The time a phase has, as the scheduler works it out when the phase starts. */
export interface PhaseBudget {
  /** Milliseconds left in the slice. */
  remaining(): number;
  /** Whether a step of `estimateMs` may start now and end before the reserve (and, in a family, within its share). */
  canStart(estimateMs: number): boolean;
  /** What the phases still ahead need kept free: their holds, and the slice's tail. */
  reserveMs: number;
  /** The most of the slice this phase's pieces may run to (`share` of it), or infinity. */
  shareMs: number;
  /** Whether the phase has run past its share: a phase starts no further piece once it has one done. */
  overShare(): boolean;
  /**
   * When a piece started now must stop: at least `minimumMs`, at most the phase's share from now,
   * and leaving the reserve free.
   */
  pieceStopAt(minimumMs: number): number;
  /** As {@link pieceStopAt}, but the share is the whole phase's: what it already ran is taken off. */
  phaseStopAt(minimumMs: number): number;
}

/** The slice a scheduler runs phases in. */
export interface SliceClock {
  /** Milliseconds left in the slice. */
  remaining(): number;
  /** The slice's whole budget, which a phase's share is a fraction of. */
  sliceMs: number;
  /** What every phase leaves for the slice's end (the index check, clone lists, the status). */
  tailMs: number;
  /** The wall clock a piece's stop time is measured on. */
  clock?: () => number;
  /** Called as each phase ends, for the slice's timings. */
  onPhaseEnd?: (name: string) => void;
}

/** Runs the phases in order; true when any of them did work. */
export async function runPhases(phases: readonly Phase[], slice: SliceClock): Promise<boolean> {
  const clock = slice.clock ?? (() => Date.now());
  const holdOf = (phase: Phase): number => (typeof phase.holdsMs === "function" ? phase.holdsMs() : (phase.holdsMs ?? 0));
  const familyStartedAt = new Map<string, number>();
  const familyProgressed = new Set<string>();
  let worked = false;
  for (let i = 0; i < phases.length; i += 1) {
    const phase = phases[i]!;
    const startedAt = phase.family === undefined ? clock() : (familyStartedAt.get(phase.family) ?? clock());
    if (phase.family !== undefined) familyStartedAt.set(phase.family, startedAt);
    const reserveMs = phase.aheadOfHolds?.() === true ? slice.tailMs : phases.slice(i + 1).reduce((sum, later) => sum + holdOf(later), slice.tailMs);
    const shareMs = phase.share === undefined ? Number.POSITIVE_INFINITY : slice.sliceMs * phase.share;
    const familyMs = (): number => (phase.family === undefined ? shareMs : shareMs - (clock() - startedAt));
    const floor = (minimumMs: number): number => (phase.family !== undefined && familyProgressed.has(phase.family) ? 0 : minimumMs);
    const budget: PhaseBudget = {
      remaining: slice.remaining,
      canStart: (estimateMs) => slice.remaining() - reserveMs >= estimateMs && (phase.family === undefined || !familyProgressed.has(phase.family) || familyMs() >= estimateMs),
      reserveMs,
      shareMs,
      overShare: () => clock() - startedAt > shareMs,
      pieceStopAt: (minimumMs) => clock() + Math.max(floor(minimumMs), Math.min(slice.remaining() - reserveMs, familyMs())),
      phaseStopAt: (minimumMs) => clock() + Math.max(minimumMs, Math.min(slice.remaining() - reserveMs, shareMs) - (clock() - startedAt)),
    };
    const did = await phase.run(budget);
    if (did) worked = true;
    if (did && phase.family !== undefined) familyProgressed.add(phase.family);
    slice.onPhaseEnd?.(phase.name);
  }
  return worked;
}
