// The owner's page and its buttons.
//
// The ViewSpec validator is closed, so a plausible-looking document is a rejection
// rather than a degraded render. `validatePage` mirrors the rules from
// `internal/viewspec` that this page could break, and the first test runs it over the
// real output — that is the check that would catch a bad block kind before Ether does.
//
// The second half is the action contract: a button that replies `{job: …}` is what
// makes Ether drive the work as a continuation job. A button that silently does
// nothing is worse than one that is missing, so an unknown action is a 404.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { PAGE_TABS, cataloguePage, emptyPage, pageTab, validatePage, MAX_DEPTH, type PageData, type Phase } from "../src/page.ts";
import { configure, dispatch } from "../src/plugin.ts";

import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { utf8Encode } from "../src/sources/bytes.ts";

const DATA = emptyPage();
const PHASES: Phase[] = ["new", "building", "failed", "ready", "updating"];

/** Every shape the page takes: each tab in each phase, with and without the parts left out when empty. */
const SHAPES: PageData[] = PAGE_TABS.flatMap((tab) =>
  PHASES.flatMap((phase) => [
    { ...emptyPage(tab), phase },
    { ...emptyPage(tab), phase, searching: true, locked: true, advice: [{ id: "device" }], nextRefreshSec: 15 },
  ]),
);

/** The actions a page offers, wherever they are. */
function offered(data: PageData): string[] {
  return [...JSON.stringify(cataloguePage(data).spec).matchAll(/"action":"([^"]+)"/g)].map((match) => match[1]!);
}

/**
 * A success body is an **object**, not a JSON string: Ether parses a page body into `{spec, data}`
 * and unmarshals an action body into a map, and neither unwraps a string. An error body keeps
 * Ether's own envelope, which is still JSON — just stringified by the shared `json()` helper — so
 * the two are read differently here on purpose.
 */
function bodyOf(response: { body: unknown }): Record<string, unknown> {
  const body = response.body;
  if (typeof body === "string") return JSON.parse(body) as Record<string, unknown>;
  assert.equal(typeof body, "object", "a body must be an object or a JSON string");
  return body as Record<string, unknown>;
}

async function view(query: Record<string, string> = {}): Promise<{ spec: Record<string, unknown>; data: Record<string, string> }> {
  const response = await dispatch({ method: "GET", path: "/ether/view/catalogue", query });
  assert.equal(response.status, 200);
  assert.equal(typeof response.body, "object", "a page body must not be stringified");
  return bodyOf(response) as never;
}

async function action(name: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await dispatch({ method: "POST", path: `/ether/action/${name}` });
  if (response.status >= 400) {
    // An error keeps Ether's envelope, which is also an object.
    return { status: response.status, body: bodyOf(response) };
  }
  // The action body is an object too: `saveActionProposal` unmarshals it straight into a map and
  // does not unwrap a JSON string, so a stringified body is `invalid plugin action result`.
  return { status: response.status, body: bodyOf(response) };
}

describe("the page document", () => {
  it("passes the rules Ether validates, because the union is closed", () => {
    for (const shape of SHAPES) assert.deepEqual(validatePage(cataloguePage(shape)), [], `${shape.tab} ${shape.phase}`);
    assert.equal(pageTab("nonsense"), "overview");
  });

  it("uses every text the manifest declares", () => {
    const { strings } = JSON.parse(readFileSync(new URL("../../manifest.json", import.meta.url), "utf8")).ether as { strings: { en: Record<string, string> } };
    const drawn = SHAPES.map((shape) => JSON.stringify(cataloguePage(shape).spec)).join("");
    assert.deepEqual([...new Set([...drawn.matchAll(/"\$t:([^"]+)"/g)].map((match) => match[1]!))].filter((key) => !(key in strings.en)), []);
    assert.deepEqual(Object.keys(strings.en).filter((key) => !drawn.includes(`"$t:${key}"`)), []);
  });

  it("is specVersion 1 with a detail layout and both sections", () => {
    const doc = cataloguePage(DATA);
    assert.equal(doc.spec.specVersion, 1);
    assert.equal(doc.spec.layout, "detail");
    assert.ok(doc.spec.header.length > 0);
    assert.ok(doc.spec.body.length > 0);
  });

  it("stays inside the depth limit, which Ether measures on the raw document", () => {
    const doc = cataloguePage(emptyPage("platforms"));
    const depth = (blocks: unknown, current: number): number => {
      if (!Array.isArray(blocks)) return current;
      return Math.max(
        current,
        ...blocks.map((block) => depth((block as { blocks?: unknown }).blocks, current + 1)),
      );
    };
    assert.ok(depth(doc.spec.body, 1) <= MAX_DEPTH);
  });

  it("uses only registered widget names", () => {
    const widgets: string[] = [];
    const walk = (blocks: unknown): void => {
      if (!Array.isArray(blocks)) return;
      for (const block of blocks as Array<{ kind: string; widget?: string; blocks?: unknown }>) {
        if (block.widget) widgets.push(block.widget);
        walk(block.blocks);
      }
    };
    walk(cataloguePage(DATA).spec.body);
    assert.deepEqual(widgets, ["ether.healthStrip", "ether.actionButton"]);
  });

  it("offers Build before the first build, a check for updates after it, and nothing while it builds", () => {
    const by = Object.fromEntries(PHASES.map((phase) => [phase, offered({ ...emptyPage(), phase })]));
    assert.deepEqual(by, { new: ["build"], building: [], failed: ["update"], ready: ["update"], updating: [] });
  });
});

describe("the validator itself", () => {
  it("catches a block kind we may not use", () => {
    const doc = cataloguePage(DATA);
    (doc.spec.body[0] as { kind: string }).kind = "made-up";
    assert.match(validatePage(doc).join(" "), /is not a block kind/);
  });

  it("catches a stray property on a known block", () => {
    const doc = cataloguePage(DATA);
    (doc.spec.body[0] as Record<string, unknown>).className = "mine";
    assert.match(validatePage(doc).join(" "), /className is not allowed/);
  });

  it("catches a reference to data that does not exist", () => {
    const doc = cataloguePage(DATA);
    (doc.spec.header[0] as Record<string, unknown>).description = { $: "missing" };
    assert.match(validatePage(doc).join(" "), /data\.missing which is not defined/);
  });

  it("catches a wrong specVersion and a wrong layout", () => {
    const doc = cataloguePage(DATA);
    (doc.spec as Record<string, unknown>).specVersion = 2;
    (doc.spec as Record<string, unknown>).layout = "fancy";
    const problems = validatePage(doc).join(" ");
    assert.match(problems, /specVersion must be 1/);
    assert.match(problems, /not list, detail or bare/);
  });
});

describe("the page route", () => {
  it("reports an empty catalogue honestly rather than zeros with no explanation", async () => {
    configure({ host: new MemoryHost() });
    const doc = await view();
    const buildable = PINNED_PLATFORMS.filter((entry) => entry.url !== null).length;
    // The denominator is what a clean install can build, not the pinned table: the rest have no list of
    // their own and would read as permanent failures.
    assert.equal(doc.data.platforms, `0 of ${buildable}`);
    assert.equal(doc.data.copies, "Checking");
    // Nothing is built until the owner presses Build (owner, 2026-12-14), and the page says so.
    assert.equal(doc.data.stateTitle, "Build your catalogue");
    assert.ok(JSON.stringify(doc.spec).includes('"action":"build"'));
    // Ether does not refresh a page whose button started a job, so this one must already be asking.
    assert.equal((doc as { nextRefreshSec?: number }).nextRefreshSec, 15);
    // And what is left to set up: no device has signed in and no account is saved.
    const advice = doc.data.advice as unknown as Array<{ id: string }>;
    assert.deepEqual(advice.map((row) => row.id), ["device", "account"]);
  });

  it("reports what has actually been built", async () => {
    const platform = PINNED_PLATFORMS.find((entry) => entry.format === "xml")!;
    const softlist = `<softwarelist name="x" description="Test">
<software name="Alpha (USA)"><description>Alpha</description><part name="cart"><dataarea name="rom">
<rom name="alpha.bin" size="1024" crc="11111111" sha1="${"a".repeat(40)}"/>
</dataarea></part></software>
</softwarelist>`;
    const host = new MemoryHost({ network: { [platform.url!]: { bytes: utf8Encode(softlist) } } });
    configure({ host });

    const { Ingest } = await import("../src/sources/ingest.ts");
    const { BlobStore } = await import("../src/sources/blob.ts");
    const { IndexStore } = await import("../src/sources/store.ts");
    const { Publisher } = await import("../src/intake/publish.ts");
    const { LIBRARY_KEY } = await import("../src/library.ts");
    const store = new IndexStore(host.kv, host);
    await new Ingest({ blobs: new BlobStore(host, LIBRARY_KEY), store, kv: host.kv }).platform(platform.slug);
    await new Publisher(host, store).publish(platform.slug);

    const doc = await view();
    const buildable = PINNED_PLATFORMS.filter((entry) => entry.url !== null).length;
    assert.equal(doc.data.platforms, `1 of ${buildable}`);
    assert.equal(doc.data.games, "1");
    assert.equal(doc.data.stateTitle, "Building your catalogue");
    assert.match(doc.data.state!, new RegExp(`^1 of ${buildable} platforms are ready\\.`));
    assert.match(doc.data.copiesSub!, /^$/, "no share of nothing counted");

    // Each tab sends its own rows only, and a search and a sort reach the Platforms tab.
    const rows = async (query: Record<string, string>) => (await view({ tab: "platforms", ...query })).data as unknown as { platformRows: Array<{ id: string; copies: string }>; sort: string; advice: unknown[] };
    const all = await rows({ sort: "missing", dir: "desc" });
    assert.deepEqual([all.platformRows.map((row) => [row.id, row.copies]), all.sort, all.advice], [[[platform.slug, "Checking"]], "missing", []]);
    assert.deepEqual((await rows({ q: "no such platform" })).platformRows, []);

    // A platform imported but since left out is not counted: the tile read 83/82 when one such
    // platform sat in the store.
    host.settings.get = () => ({ platformsLeftOut: [platform.slug] });
    const kept = (await view()).data as { platforms: string };
    assert.equal(kept.platforms, `0 of ${buildable - 1}`);

    // Finished: the page stops asking for itself, until a build runs again.
    host.settings.get = () => ({ platformsLeftOut: PINNED_PLATFORMS.filter((entry) => entry.slug !== platform.slug).map((entry) => entry.slug) });
    const finished = (await view()) as unknown as { spec: unknown; data: { platformsSub: string; stateTitle: string }; nextRefreshSec?: number };
    assert.deepEqual([finished.data.platformsSub, finished.data.stateTitle, finished.nextRefreshSec], ["Up to date", "", undefined]);
    await host.kv.put("build:v1:run", JSON.stringify({ startedAt: Date.now(), aliveUntil: Date.now() + 60_000 }));
    const again = (await view()) as unknown as typeof finished;
    assert.deepEqual([again.data.platformsSub, again.nextRefreshSec], ["Checking for updates", 15]);
  });
});

describe("the buttons", () => {
  it("answers build with a job Ether will drive", async () => {
    configure({ host: new MemoryHost() });
    const { status, body } = await action("build");
    assert.equal(status, 200);
    // `{job}` is the whole mechanism: Ether calls /ether/job/build-catalogue until
    // it reports done, and that is what gives the owner progress and a cancel.
    assert.equal(body.job, "build-catalogue");
    assert.match(String(body.toast), /This page shows progress/);
    assert.equal(body.label, "Building the catalogue");
    assert.equal(body.refresh, true);
  });

  it("no longer offers prefetch, because a play does not need one", async () => {
    // The per-item sweep is gone: a resolve defers to `/ether/job/prepare-item` only for the item
    // somebody asked for (v0.3.13 pending replies, ether#533). An action that no longer exists is a
    // 404 rather than a button that starts nothing.
    configure({ host: new MemoryHost() });
    const { status } = await action("prefetch");
    assert.equal(status, 404);
  });

  it("refuses an unknown action instead of pretending to succeed", async () => {
    configure({ host: new MemoryHost() });
    const { status, body } = await action("delete-everything");
    assert.equal(status, 404);
    assert.match(String(body.detail ?? body.error ?? JSON.stringify(body)), /delete-everything/);
  });

  it("names a job route that exists", async () => {
    configure({ host: new MemoryHost() });
    for (const name of ["build", "update", "index"]) {
      const { body } = await action(name);
      const route = `/ether/job/${String(body.job)}`;
      const response = await dispatch({ method: "POST", path: route, body: {} });
      // A job route answering 200 with a progress line is the proof the button's
      // target is real; a 404 here would mean a button that starts nothing.
      assert.equal(response.status, 200, `${route} answered ${response.status}`);
    }
  });
});
