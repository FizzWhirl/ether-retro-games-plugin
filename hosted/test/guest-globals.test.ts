// The build refuses a bundle that uses a global the guest lacks. Each pattern is run on a use of it: the
// one for `fetch` was once escaped as literal text, and so refused nothing.
import assert from "node:assert/strict";
import { it } from "node:test";

import { missingGlobals } from "../scripts/guest-globals.ts";

it("a use of a global the guest lacks is refused", () => {
  for (const use of [
    "Buffer.from(x)",
    "process.env.HOME",
    "new URLSearchParams(q)",
    "new TextEncoder()",
    "new TextDecoder()",
    "new URL(link)",
    "structuredClone(x)",
    "await fetch(link)",
    "(fetch(link))",
    "globalThis.fetch(link)",
    "fetch (link)",
    "fetch?.(link)",
    "{ ...fetch(link) }",
    "setTimeout(done, 5)",
  ]) assert.equal(missingGlobals(`const y = ${use};`).length, 1, use);
});

it("a method called fetch, a probe and a comment are not", () => {
  for (const fine of [
    "await blobs.fetch(link);",
    "class Blobs { async fetch(link) { return link; } }",
    "prefetch(link);",
    "function fetch(link) { return link; }",
    'typeof TextEncoder === "undefined";',
    "// fetch(link) is not here",
    "/* new URL(link) */",
  ]) assert.deepEqual(missingGlobals(fine), [], fine);
});
