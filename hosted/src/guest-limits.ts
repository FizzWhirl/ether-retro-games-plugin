// Spread is not free in the guest, and past 65,535 elements it is not legal.
//
// Ether runs plugin code under QuickJS (`third_party/qjs/qjs.wasm`), which raises
// **"too many arguments in function call (only 65535 allowed)"** when a call is made with more
// arguments than that. `target.push(...items)` is exactly such a call: the spread becomes one
// argument per element. Node has no such limit, so nothing here can be caught by a test unless
// the fixture is enormous — which is precisely how it escaped.
//
// Measured on a live install: `3ds` failed its whole ingest with that message. The dump read 240
// members per slice correctly for hours, then the final slice assembled the whole source —
// **84,176 signatures over 5,760 members** — and `dumpRecords` turned them into **81,101
// records**, which `records.push(...converted)` passed as 81,101 arguments. The platform was
// left with no games, and because the dump cursor had just been cleared in the same step, every
// retry started again at member 0.
//
// Both numbers were measured by running this package's own `signaturesIn`/`dumpRecords` over the
// cached dump, not estimated. The largest single member holds 22,655 signatures, so per-slice
// chunks are safe; it is the assembly of the entire source that breaks.
//
// So: append with a loop. It costs nothing measurable and removes a limit that only appears on
// the largest sources — which are the ones an operator waited longest for.
//
// ## The exact rule, measured against the engine
//
// Run through `fastschema/qjs` with Ether's own `qjs.wasm`, 70,000 elements each:
//
// | shape                            | 70,000 elements |
// | -------------------------------- | --------------- |
// | `f(...b)`, `f(1, ...b)`          | **throws**      |
// | `[...b]`, `[...a, ...b]`         | fine            |
// | `f(arr)` — one array argument    | fine            |
// | `JSON.stringify(arr)`            | fine            |
// | `new Set(arr)`, `for (x of arr)` | fine            |
// | `function f(...rest)`            | fine            |
//
// The threshold is exact: **65,535 arguments run, 65,536 throws.** So the limit is the number of
// *arguments in a call*, not the length of an array — `kinds.upsert(ids)` with 81,101 ids is one
// argument and is fine, while `records.push(...records)` with 81,101 elements is not. That
// distinction is why a regex for `push(...` is the wrong guard; `test/guest-limits.test.ts`
// classifies each `...` by the bracket that encloses it instead.

/** Append every item, one at a time, instead of `target.push(...items)`. */
export function appendAll<T>(target: T[], items: readonly T[]): void {
  for (const item of items) target.push(item);
}
