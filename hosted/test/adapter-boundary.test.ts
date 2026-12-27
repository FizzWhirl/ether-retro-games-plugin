// A request that came through the RomM adapter answers only RomM's routes.
//
// Ether's adapter proxy relays **every** sub-path under the adapter's prefix to the plugin, as
// `/ether/v1/frontend/romm/<sub-path>`, with the signed-in viewer's headers
// (`frontendadapter/proxy.go` `proxyHandler`, `adapter.go` `pluginPath`; docs/upstream/contract.md).
// The owner's routes (`/ether/configure`, the setup tests, the jobs, the page's actions) are Ether's to
// call, never a viewer's: one reached through the adapter is a viewer resetting the Build's lease or
// starting the catalogue build.

import { adapterRequest } from "../src/testing/ether-proxy.ts";
import assert from "node:assert/strict";
import { beforeEach, describe, it } from "node:test";

import { configure, dispatch } from "../src/plugin.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { BUILD_RUN_KEY } from "../src/intake/build-run.ts";
import { bodyOf } from "./body.ts";

const ADAPTER = "/ether/v1/frontend/romm";

const OWNER_ROUTES = [
  ["POST", "/ether/configure"],
  ["GET", "/ether/configure"],
  ["POST", "/ether/action/setup-catalogue"],
  ["GET", "/ether/v1/setup/game/test"],
  ["GET", "/ether/v1/setup/account/test"],
  ["GET", "/ether/v1/setup/igdb-test"],
  ["GET", "/ether/test"],
  ["GET", "/ether/health"],
  ["POST", "/ether/job/maintain"],
  ["POST", "/ether/job/build-catalogue"],
  ["GET", "/ether/view/catalogue"],
  ["POST", "/ether/schedule/maintain"],
  ["POST", "/ether/v1/kinds/game/resolve"],
] as const;

describe("a request through the RomM adapter", () => {
  let host: MemoryHost;
  beforeEach(() => {
    host = new MemoryHost();
    configure({ host, catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
  });

  for (const [method, path] of OWNER_ROUTES) {
    it(`never reaches the owner's ${method} ${path}`, async () => {
      const response = await dispatch({ method, ...adapterRequest(path), headers: { "X-Ether-Viewer": "2" }, body: "{}" });
      assert.equal(response.status, 404);
      // RomM's 404, since the caller speaks RomM.
      const body = bodyOf(response) as { detail?: unknown; error?: unknown };
      assert.equal(typeof body.detail, "string", `the body was ${JSON.stringify(response.body)}`);
      assert.equal(body.error, undefined);
    });
  }

  it("does not touch the Build's run when it names /ether/configure", async () => {
    await host.kv.put(BUILD_RUN_KEY, "kept");
    await dispatch({ method: "POST", path: `${ADAPTER}/ether/configure`, headers: { "X-Ether-Viewer": "2" }, body: "{}" });
    assert.equal(await host.kv.get(BUILD_RUN_KEY), "kept");
  });

  it("still answers RomM's routes", async () => {
    const response = await dispatch({ method: "GET", path: `${ADAPTER}/api/heartbeat`, headers: { "X-Ether-Viewer": "2" } });
    assert.equal(response.status, 200);
  });

  it("leaves Ether's own calls to the owner routes answered", async () => {
    const response = await dispatch({ method: "GET", path: "/ether/health" });
    assert.equal(response.status, 200);
  });
});
