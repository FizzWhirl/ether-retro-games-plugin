// The first words of a `prepare-item` job's progress, which is what a person waiting on a download reads.
//
// The verdict comes first and what was done after it: the rest names files and archives, for whoever
// looks into one. `httpFailuresIn` (`sources/health-log.ts`) reads the refusals out of that part.

const VERDICTS = {
  ready: "Ready to download.",
  none: "No copy found.",
  /** Nothing could be fetched in advance, but an indexer or Minerva has a file the download itself asks for. */
  others: "No copy ready yet. The download tries your other sources next.",
  incomplete: "No complete copy found.",
  /** One particular copy, chosen on the device, turned out not to be usable. */
  unusable: "That copy could not be used.",
  looking: "Looking for a copy.",
  nothing: "Nothing to prepare.",
} as const;

export function jobLine(verdict: keyof typeof VERDICTS, detail = ""): string {
  return detail === "" ? VERDICTS[verdict] : `${VERDICTS[verdict]} ${detail}`;
}
