// The metadata job and the page's descriptions tile.
//
// LaunchBox's text ships in the built catalogue (ADR-0081, `catalogue-metadata.test.ts` covers it at
// its seam), so the job reads no LaunchBox archive and the tile counts what the adopted catalogue
// describes. These pin the wiring: no button of its own, and a tile that says why it is empty.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { configure, dispatch } from "../src/plugin.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";

async function call(host: MemoryHost, path: string, method = "GET"): Promise<{ status: number; body: any }> {
  configure({ host });
  const response = await dispatch({ method, path });
  const body = typeof response.body === "string" ? response.body : JSON.stringify(response.body);
  return { status: response.status, body: JSON.parse(body as string) };
}

describe("the action", () => {
  it("no longer has an action of its own, because the build carries it", async () => {
    const { status } = await call(new MemoryHost(), "/ether/action/metadata", "POST");
    assert.equal(status, 404);
  });

  it("still answers 404 for an action nobody declared", async () => {
    const { status } = await call(new MemoryHost(), "/ether/action/invented", "POST");
    assert.equal(status, 404);
  });
});

describe("the page", () => {
  it("offers no button of its own, only the build's", async () => {
    const { body } = await call(new MemoryHost(), "/ether/view/catalogue");
    const serialised = JSON.stringify(body.spec);
    assert.doesNotMatch(serialised, /"action":"metadata"/);
    assert.match(serialised, /"action":"build"/);
  });
});
