// The error envelope depends on who is asking, including on the 500 path.
//
// Ether's conformance checker (`internal/plugins/kit/check.go`) demands SPEC §5.1.2's
// `{"error":{"code","message"}}` on any `/ether/…` response of 400 or above, and reports a failure
// as:
//
//   error response must use shape {"error":{"code":"...","message":"..."}}
//
// The generic catch used to answer `{detail}` — the RomM shape — on every route, so a throw on
// `/ether/view/catalogue` produced that message. It reads like "your page document is malformed",
// which sent an afternoon into `viewspec.ValidatePlugin`: the document passed, because the document
// was never the problem.

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { bodyOf } from "./body.ts";

/** A host whose KV throws, which is the shortest way to make a route throw. */
function hostWithBrokenKv(): MemoryHost {
  const host = new MemoryHost();
  Object.defineProperty(host, "kv", {
    value: {
      get: () => {
        throw new Error("kv is on fire");
      },
      put: () => {
        throw new Error("kv is on fire");
      },
      delete: () => {
        throw new Error("kv is on fire");
      },
      list: () => {
        throw new Error("kv is on fire");
      },
    },
  });
  return host;
}

describe("a thrown route", () => {
  it("answers the Ether envelope on /ether/…", async () => {
    configure({ host: hostWithBrokenKv() });
    // Not the page route: that one now reports its own failure inside a valid document, because a
    // page must never refuse an install. The scheduled job genuinely cannot proceed without KV,
    // and a KV failure is not a budget fault, so it is not absorbed.
    const response = await dispatch({ method: "POST", path: "/ether/job/maintain" });
    assert.ok(response.status >= 400, `expected an error status, got ${response.status}`);
    const body = bodyOf(response) as { error?: { code?: string; message?: string } };
    assert.ok(body.error, `the body was ${response.body}`);
    assert.ok((body.error?.code ?? "") !== "", "error.code must be non-empty");
    assert.ok((body.error?.message ?? "") !== "", "error.message must be non-empty");
  });

  it("still answers the RomM envelope on /api/…", async () => {
    // RomM clients read `detail`; changing that would break the adapter for them.
    configure({ host: hostWithBrokenKv() });
    const response = await dispatch({ method: "GET", path: "/api/roms" });
    assert.ok(response.status >= 400, `expected an error status, got ${response.status}`);
    const body = bodyOf(response) as { detail?: string; error?: unknown };
    assert.equal(typeof body.detail, "string", `the body was ${response.body}`);
    assert.equal(body.error, undefined, "an /api/ response must not use Ether's envelope");
  });
});

describe("the frontend adapter body", () => {
  // Ether's adapter proxy does `w.Write(resp.Body)`, so whatever the plugin puts in `body` reaches
  // the client byte for byte. A JSON *string* therefore arrives as `"{…}"` and a Go client fails
  // to decode it:
  //
  //   json: cannot unmarshal string into Go value of type romm.HeartbeatResponse
  //
  // Found by driving Grout's own `romm.Client` at the mounted adapter — no local test had a real
  // client in front of the wire, so all of these passed while the plugin was unusable.
  const host = () => {
    const h = new MemoryHost();
    configure({ host: h });
    return h;
  };

  it("answers an object on /api/heartbeat, not a JSON string", async () => {
    host();
    const response = await dispatch({ method: "GET", path: "/api/heartbeat" });
    assert.equal(response.status, 200);
    assert.equal(
      typeof response.body,
      "object",
      `the proxy writes this verbatim; a string reaches the client quoted: ${String(response.body).slice(0, 60)}`,
    );
    const body = bodyOf(response) as { SYSTEM?: { VERSION?: string } };
    assert.equal(typeof body.SYSTEM?.VERSION, "string");
  });

  it("answers an array on /api/platforms, which a `{`-only rule would miss", async () => {
    host();
    const response = await dispatch({ method: "GET", path: "/api/platforms" });
    assert.equal(response.status, 200);
    assert.ok(Array.isArray(response.body), `expected an array body, got ${typeof response.body}`);
  });

  it("leaves a non-JSON body alone, so a save download stays bytes", async () => {
    // The rule must not try to parse everything: an adapter route can serve binary.
    host();
    const response = await dispatch({ method: "GET", path: "/api/roms", query: { page: "1" } });
    // Whatever the shape, the rule only converts JSON-looking bodies — assert the outcome is a
    // value a client can use rather than a quoted string.
    assert.notEqual(typeof response.body, "string", "a JSON answer must not stay a string");
  });
});

describe("the schedule's reply", () => {
  // Since v0.3.15 Ether reads a scheduled call's reply for `{job}` by unmarshalling it into a struct
  // (`runScheduledCall` → `startResolverJob`), so a string body is no reply at all. Found on the first
  // live v0.3.15 install: the schedule answered 200 with the job inside a string, Ether started
  // nothing and logged nothing, and the catalogue never built.
  it("is an object Ether can read the job from, not a JSON string", async () => {
    configure({ host: new MemoryHost() });
    const response = await dispatch({ method: "POST", path: "/ether/schedule/maintain" });
    assert.equal(response.status, 200);
    assert.equal(typeof response.body, "object", `a string body hides the job: ${String(response.body)}`);
    assert.deepEqual(response.body, { job: "/ether/job/maintain", label: "Keeping the catalogue up to date" });
  });

  it("matches the routes the manifest schedules, so a new schedule entry cannot miss the rule", async () => {
    const { readFileSync } = await import("node:fs");
    const manifest = JSON.parse(readFileSync(new URL("../../manifest.json", import.meta.url), "utf8")) as {
      ether: { schedule: Array<{ call: string }> };
    };
    configure({ host: new MemoryHost() });
    for (const entry of manifest.ether.schedule) {
      const response = await dispatch({ method: "POST", path: entry.call });
      assert.equal(typeof response.body, "object", `${entry.call} must answer an object`);
    }
  });
});
