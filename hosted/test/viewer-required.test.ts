// What is kept for a viewer is refused to a request with none, by one rule: reading `Context.viewer`.
// A list of the routes that need one was kept beside the routes, and missed the device routes; the
// library stays everyone's.

import { adapterRequest } from "../src/testing/ether-proxy.ts";
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { configure, dispatch } from "../src/plugin.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";

const KEPT_FOR_A_VIEWER = [
  ["GET", "/api/saves"],
  ["GET", "/api/states"],
  ["GET", "/api/collections"],
  ["GET", "/api/devices"],
  ["POST", "/api/devices"],
  ["GET", "/api/devices/dev-1"],
  ["PUT", "/api/devices/dev-1"],
  ["POST", "/api/devices/dev-1/installs/claim"],
  ["POST", "/api/sync/negotiate", { device_id: "dev-1", saves: [] }],
  ["GET", "/api/play-sessions"],
  ["GET", "/api/activity"],
  ["PUT", "/api/roms/1/props"],
] as Array<[string, string, unknown?]>;

describe("a request with no signed-in viewer", () => {
  beforeEach(() => configure({ host: new MemoryHost(), catalogue: new InMemoryCatalogue(FIXTURE_GAMES) }));

  for (const [method, path, body] of KEPT_FOR_A_VIEWER) {
    it(`is refused ${method} ${path}`, async () => {
      const response = await dispatch({ method, ...adapterRequest(path), headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
      assert.equal(response.status, 401, JSON.stringify(response.body));
    });
  }

  for (const path of ["/api/roms", "/api/platforms", "/api/collections/smart", "/api/users/me"]) {
    it(`is answered GET ${path}, which is the library's`, async () => {
      assert.equal((await dispatch({ method: "GET", ...adapterRequest(path) })).status, 200);
    });
  }
});
