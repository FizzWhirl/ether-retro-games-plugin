// Globals Node has and the guest (QuickJS) does not, looked for in the built bundle (`build.mjs`): a use
// of one passes every test and is a `ReferenceError` in Ether.

const MISSING: ReadonlyArray<readonly [RegExp, string]> = [
  [/\bBuffer\b/, "Buffer: the guest has no Buffer"],
  [/\bprocess\.env\b/, "process.env: the guest has no environment"],
  [/\bURLSearchParams\b/, "URLSearchParams: use qs.ts"],
  // Construction, not the name: `sources/bytes.ts` probes for these and falls back.
  [/\bnew TextEncoder\b/, "new TextEncoder(): use sources/bytes.ts utf8Encode"],
  [/\bnew TextDecoder\b/, "new TextDecoder(): use sources/bytes.ts utf8Decode"],
  [/\bnew URL\s*\(/, "new URL(): use qs.ts httpParts"],
  [/\bstructuredClone\b/, "structuredClone: the guest has none"],
  // A bare call, not a method of that name: neither `blobs.fetch(url)` nor its `async fetch(url) {`.
  [/(?<![\w$])(?<![^.]\.)(?<!\b(?:async|function) )fetch\s*(?:\?\.\s*)?\(|\bglobalThis\.fetch\b/, "fetch(): use the host's http service"],
  [/(?<![\w.$])set(?:Timeout|Interval)\s*\(/, "a timer: the guest has none; use spinWait"],
];

/** Comments removed, crudely (a `//` in a string goes too): several of these names are discussed in one. */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:\\])\/\/[^\n]*/g, "$1");
}

/** What `code` uses that the guest lacks, one line each. */
export function missingGlobals(code: string): string[] {
  const scannable = stripComments(code);
  return MISSING.filter(([pattern]) => pattern.test(scannable)).map(([, why]) => `bundle uses ${why}`);
}
