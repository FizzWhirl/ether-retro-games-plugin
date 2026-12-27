// Reading a field of a parsed JSON body or answer, which may be anything.

/** A string field, trimmed, or "" for anything that is not a string. */
export function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}
