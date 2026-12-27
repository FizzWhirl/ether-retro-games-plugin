// Reading a response body, whichever form it arrives in.
//
// A hosted plugin's `body` field is a JSON string, and that is what Grout reads. Three of Ether's
// own consumers parse the body themselves and never unwrap a string — `handleView`,
// `saveActionProposal` and the action-job runner — so those three routes answer with an **object**
// instead (see `forEther` in `src/plugin.ts`).
//
// A test therefore cannot assume either form. This helper accepts both, so a test asserts what the
// route *says*, not which shape the transport used, and the shape itself is asserted where it
// matters: `test/envelope.test.ts` for the error envelope and the parity of the two forms.

import assert from "node:assert/strict";

/**
 * A JSON body, from either a string or an already-decoded object.
 *
 * Typed `any` by default so a test can read it exactly as it read `JSON.parse(response.body)` —
 * these assertions are about payload contents, and re-typing every one of them would be noise.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function bodyOf<T = any>(response: { body: unknown }): T {
  const body = response.body;
  if (typeof body === "string") return JSON.parse(body) as T;
  assert.equal(typeof body, "object", `a body must be an object or a JSON string, got ${typeof body}`);
  assert.notEqual(body, null, "a body must not be null");
  return body as T;
}

/**
 * Assert a body arrived as an object rather than a JSON string.
 *
 * Used where the shape is the contract: Ether's parsers do not unwrap a string, so a route that
 * regresses to stringifying its body fails at install rather than in a unit test.
 */
export function assertObjectBody(response: { body: unknown }, what = "body"): void {
  assert.equal(
    typeof response.body,
    "object",
    `${what} must not be stringified: Ether parses it and does not unwrap a JSON string`,
  );
}
