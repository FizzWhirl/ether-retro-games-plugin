// Ether's guided setup (Plugin setup, Ether v0.4.0, ether#1358; `intake/guided-setup.ts`): the steps
// the manifest declares, and each step's test and action answered through the routes a real Ether
// calls. Ether's rules for a step are in docs/upstream/contract.md, "Guided setup".

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, describe, it } from "node:test";

import { MemoryHost } from "../src/testing/memory-host.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { FIXTURE_GAMES, InMemoryCatalogue } from "../src/testing/fixture-catalogue.ts";
import { touchRun } from "../src/intake/build-run.ts";
import { catalogueStep, clearSetupNotes, sourcePluginStep } from "../src/intake/guided-setup.ts";
import { clearIgdbState } from "../src/sources/igdb.ts";
import { clearRaState } from "../src/sources/retroachievements.ts";
import { gameExternalId } from "../src/intake/items.ts";
import { rememberRemote } from "../src/sources/remote-streams.ts";
import { bodyOf } from "./body.ts";
import { SETTINGS_KEYS } from "../src/settings.ts";

const manifest = JSON.parse(readFileSync(new URL("../../manifest.json", import.meta.url), "utf8"));
const schema = JSON.parse(readFileSync(new URL("../../settings.schema.json", import.meta.url), "utf8"));

type Step = {
  key: string;
  title: string;
  body: string;
  fields: string[];
  fieldHelp?: Record<string, string>;
  test?: string;
  action?: string;
  waitFor?: boolean;
  link?: string;
  appToken?: string;
  testLabel?: string;
  actionLabel?: string;
  linkLabel?: string;
  required: boolean;
  optional?: boolean;
};
const steps: Step[] = manifest.ether.contributes.setup.steps;
const step = (key: string) => steps.find((s) => s.key === key)!;

// Each test is a fresh install, so this instance has noted nothing yet.
beforeEach(() => clearSetupNotes());

async function post(path: string, body: unknown = { step: "x", fields: {} }): Promise<{ ok: boolean; detail: string; job?: string }> {
  const response = await dispatch({ method: "POST", path, body });
  assert.equal(response.status, 200, path);
  // Ether unmarshals a step's answer itself: an object, never a JSON string.
  assert.equal(typeof response.body, "object", path);
  return bodyOf(response);
}

function hostWithSources(answer: (query: { kind: string }) => unknown): MemoryHost {
  const host = new MemoryHost();
  Object.assign(host, { sources: { resolve: answer } });
  configure({ host });
  return host;
}

describe("the steps the manifest declares", () => {
  it("walk from an empty install to a device that has a game, in order", () => {
    assert.deepEqual(
      steps.map((s) => s.key),
      ["catalogue", "sources", "account", "device", "game", "extras", "collections"],
    );
  });

  it("collect only settings the schema declares, so each field draws as its own control", () => {
    for (const s of steps) for (const field of s.fields) assert.ok(SETTINGS_KEYS.includes(field), `${s.key}: ${field}`);
    // The choices a first build reads are made before it runs.
    assert.deepEqual(steps[0]!.fields, ["platformsLeftOut", "listedKinds", "oneGameOneRomEnabled", "oneGameOneRomRegionOrder", "oneGameOneRomLanguages"]);
  });

  it("require nothing, so the library is never hidden behind setup", () => {
    assert.deepEqual(steps.filter((s) => s.required).map((s) => s.key), []);
    assert.deepEqual(steps.filter((s) => s.optional).map((s) => s.key), ["sources", "account", "extras", "collections"]);
  });

  it("keep Ether's copy rules", () => {
    // `LintCopy` counts runes of the trimmed text (`internal/plugins/manifest.go`), Markdown and
    // link targets included; the intro and closing may hold paragraphs, a body may not
    // (`validateSetup`, `internal/plugins/setup.go:49-54,73-77` at v0.4.1-beta.1).
    const runes = (text: string) => [...text.trim()].length;
    const { intro, closing } = manifest.ether.contributes.setup as { intro: string; closing: string };
    for (const [name, text] of Object.entries({ intro, closing })) {
      assert.ok(runes(text) > 0, `${name} is missing`);
      assert.ok(runes(text) <= 300, `${name} is ${runes(text)} characters`);
      assert.doesNotMatch(text, /[—–!]|\b(simply|just|easily)\b/i, name);
      assert.match(text.match(/\p{L}/u)?.[0] ?? "A", /\p{Lu}/u, `${name}: sentence case`);
      const words = text.trim().split(/\s+/);
      assert.ok(words.filter((w) => /^\p{Lu}/u.test(w)).length * 3 <= words.length * 2, `${name}: Title Case`);
    }
    for (const s of steps) {
      assert.ok(runes(s.title) <= 60, `${s.key}: title`);
      assert.ok(runes(s.body) <= 300, `${s.key}: body is ${runes(s.body)} characters`);
      assert.doesNotMatch(s.body, /[\r\n]/, `${s.key}: body is one paragraph`);
      for (const label of [s.testLabel, s.actionLabel, s.linkLabel]) if (label) assert.ok(runes(label) <= 40, `${s.key}: ${label}`);
      for (const [field, help] of Object.entries(s.fieldHelp ?? {})) {
        assert.ok(runes(help) <= 120, `${s.key}: ${field}`);
        assert.ok(s.fields.includes(field), `${s.key}: help for ${field}, which the step does not collect`);
      }
      for (const text of [s.title, s.body, s.testLabel, s.actionLabel, s.linkLabel, ...Object.values(s.fieldHelp ?? {})]) {
        if (text === undefined) continue;
        assert.doesNotMatch(text, /[—–!]|\b(simply|just|easily)\b/i, `${s.key}: ${text}`);
        // Sentence case as `LintCopy` reads it: the first letter a capital, and no more than two
        // thirds of the words capitalised ("Connect Grout or Argosy" is refused as Title Case).
        assert.match(text.match(/\p{L}/u)?.[0] ?? "A", /\p{Lu}/u, `${s.key}: ${text}`);
        const words = text.trim().split(/\s+/);
        const caps = words.filter((w) => /^\p{Lu}/u.test(w)).length;
        assert.ok(words.length < 3 || caps * 3 <= words.length * 2, `${s.key}: Title Case in ${text}`);
      }
      if (s.waitFor || s.link) assert.ok(s.test, `${s.key}: a waiting or linked step needs a test`);
      if (s.link) assert.match(s.link, /^\/(?!\/|ether)[^.]*$/, `${s.key}: a console route`);
      if (s.action) assert.match(s.action, /^\/ether\/action\/[a-z-]+$/, s.key);
    }
  });

  it("open with what the setup leads to and close with what keeps running", () => {
    // No feature list, no celebration, no steps repeated.
    const { intro, closing } = manifest.ether.contributes.setup as { intro: string; closing: string };
    assert.match(intro, /everything marked optional can wait/);
    assert.match(intro, /in the background/);
    assert.match(closing, /keeps itself up to date/);
    for (const s of steps) assert.ok(!closing.includes(s.title), `the closing repeats "${s.title}"`);
  });

  it("say what each step asks for, not when it passes: the wizard shows that itself", () => {
    for (const s of steps) {
      assert.doesNotMatch(s.body, /\b(finish(es|ed)?|passes|this step (is )?done)\b/i, `${s.key}: ${s.body}`);
    }
  });

  it("collect only settings the schema has", () => {
    const keys = new Set<string>();
    const walk = (value: unknown): void => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === "object") {
        const o = value as Record<string, unknown>;
        if (typeof o.key === "string") keys.add(o.key);
        Object.values(o).forEach(walk);
      }
    };
    walk(schema);
    for (const s of steps) for (const field of s.fields) assert.ok(keys.has(field), `${s.key}: ${field}`);
    assert.deepEqual(step("extras").fields, ["igdbClientId", "igdbClientSecret", "raApiKey", "raUsername"]);
    assert.deepEqual(step("account").fields, ["archiveOrgUsername", "archiveOrgPassword"]);
    assert.equal(step("sources").title, "Add more places to download from");
    assert.doesNotMatch(step("collections").title, /Argosy/i);
  });

  it("name a route this plugin answers for every test and action", async () => {
    configure({ host: new MemoryHost() });
    for (const s of steps) {
      for (const path of [s.test, s.action]) {
        if (!path) continue;
        const response = await dispatch({ method: "POST", path, body: {} });
        assert.equal(response.status, 200, `${s.key}: ${path}`);
      }
    }
  });

  // The RomM app needs an Ether token now (ADR-0083), but an app sign-in hands the owner a token to
  // paste, and neither Grout nor Argosy has a field for one: both sign in by pairing (ADR-0084).
  it("make no app sign-in: Grout and Argosy pair instead of taking a pasted token", () => {
    const adapter = manifest.ether.contributes.frontendAdapters.find((a: { key: string }) => a.key === "romm");
    assert.equal(adapter.auth, "ether_token");
    assert.deepEqual(steps.filter((s) => s.appToken !== undefined).map((s) => s.key), []);
  });
});

describe("1. Build the catalogue", () => {
  it("starts the Build job, whose progress the wizard shows", async () => {
    configure({ host: new MemoryHost() });
    const answer = await post(step("catalogue").action!, {});
    assert.equal(answer.ok, true);
    assert.equal(answer.job, "build-catalogue");
  });

  it("waits until a build is running", async () => {
    configure({ host: new MemoryHost() });
    const answer = await post(step("catalogue").test!);
    assert.equal(answer.ok, false);
    assert.match(answer.detail, /Build the catalogue/);
  });

  it("says how many games are listed, and that it builds while none is yet", async () => {
    const host = new MemoryHost();
    assert.deepEqual(await catalogueStep(host, { done: 82, total: 82, games: 95_076 }), { ok: true, detail: "95,076 games on 82 of 82 platforms. It is checked for changes daily." });
    const imported = await catalogueStep(host, { done: 1, total: 82, games: 0 });
    assert.equal(imported.ok, true);
    assert.match(imported.detail, /^The catalogue is building\./);
  });

  it("passes once the Build is running, before any game is in", async () => {
    const host = new MemoryHost();
    configure({ host });
    await touchRun(host.kv, Date.now());
    const answer = await post(step("catalogue").test!);
    assert.equal(answer.ok, true);
    assert.match(answer.detail, /carries on after you close this/);
  });
});

describe("2. Sources", () => {
  it("waits while Ether has no indexer and no debrid service", async () => {
    hostWithSources((q) => (q.kind === "indexers" ? { candidates: [], indexers: [] } : { candidates: [], enabled: false }));
    const answer = await post(step("sources").test!);
    assert.equal(answer.ok, false);
    assert.match(answer.detail, /^No indexer or debrid service is set up in Ether yet\./);
  });

  it("passes on an indexer, naming the first few", async () => {
    const indexers = [1, 2, 3, 4, 5].map((i) => ({ indexerId: String(i), indexer: `Indexer ${i}` }));
    hostWithSources((q) => (q.kind === "indexers" ? { candidates: [], indexers } : { candidates: [], enabled: false }));
    const answer = await post(step("sources").test!);
    assert.equal(answer.ok, true);
    assert.match(answer.detail, /^Ether has 5 indexers: Indexer 1, Indexer 2, Indexer 3 and 2 more\./);
  });

  it("does not count a source plugin as one of the owner's indexers", async () => {
    const indexers = [{ indexerId: "torrent-1", indexer: "Torrent indexer" }, { indexerId: "plugin:other.sources", indexer: "Other Sources" }];
    hostWithSources((q) => (q.kind === "indexers" ? { indexers } : { enabled: false }));
    const answer = await post(step("sources").test!);
    assert.equal(answer.detail, "Ether has 1 indexer: Torrent indexer.");
  });

  it("passes the Marketplace version's step on Retro Games Sources, and on no other source plugin", async () => {
    let indexers = [{ indexerId: "plugin:other.sources", indexer: "Other Sources" }];
    const host = hostWithSources(() => ({ indexers }));
    assert.equal((await sourcePluginStep(host)).ok, false);
    indexers = [...indexers, { indexerId: "plugin:community.fizzwhirl.retro-games-sources", indexer: "Retro Games Sources" }];
    assert.equal((await sourcePluginStep(host)).ok, true);
  });

  it("offers Ether's indexers by id and name for the settings to leave out, and none when it cannot say", async () => {
    const indexers = [{ indexerId: "torrent-1", indexer: "Torrent indexer" }, { indexerId: "usenet-1", indexer: "Usenet indexer" }];
    hostWithSources((q) => (q.kind === "indexers" ? { indexers } : {}));
    const response = await dispatch({ method: "GET", path: "/ether/options/indexerSkip" });
    assert.equal(response.status, 200);
    assert.deepEqual(bodyOf(response), [{ value: "torrent-1", label: "Torrent indexer" }, { value: "usenet-1", label: "Usenet indexer" }]);
    hostWithSources(() => {
      throw new Error("denied");
    });
    assert.deepEqual(bodyOf(await dispatch({ method: "GET", path: "/ether/options/indexerSkip" })), []);
  });

  it("passes on a debrid service alone", async () => {
    hostWithSources((q) => (q.kind === "indexers" ? { candidates: [], indexers: [] } : { candidates: [], enabled: true }));
    const answer = await post(step("sources").test!);
    assert.equal(answer.ok, true);
    assert.match(answer.detail, /debrid service is on/);
  });

  it("checks again when Ether does not answer", async () => {
    hostWithSources(() => {
      throw new Error("denied");
    });
    const answer = await post(step("sources").test!);
    assert.equal(answer.ok, false);
    assert.match(answer.detail, /did not say/);
  });
});

describe("3. Add metadata sources", () => {
  beforeEach(() => {
    clearIgdbState();
    clearRaState();
  });

  function setupHost(settings: Record<string, unknown>, secrets: Record<string, string>, failRa = false) {
    const called: string[] = [];
    const host = new MemoryHost({
      respond: (req) => {
        if (req.url.includes("id.twitch.tv")) {
          called.push("twitch");
          return { status: 200, body: JSON.stringify({ access_token: "tok", expires_in: 3600 }) };
        }
        if (req.url.includes("api.igdb.com")) {
          called.push("igdb");
          return { status: 200, body: JSON.stringify([{ id: 1 }]) };
        }
        if (req.url.includes("retroachievements.org")) {
          called.push("ra");
          return failRa ? { status: 401, body: "unauthorized" } : { status: 200, body: JSON.stringify({ ID: 1, Achievements: {} }) };
        }
        return undefined;
      },
    });
    host.settings.get = () => settings;
    for (const [k, v] of Object.entries(secrets)) host.secrets.set(k, v);
    configure({ host });
    return called;
  }

  it("asks for at least one service when neither is entered", async () => {
    const called = setupHost({}, {});
    const answer = await post(step("extras").test!);
    assert.equal(answer.ok, false);
    assert.match(answer.detail, /IGDB keys, a RetroAchievements key, or both/);
    assert.deepEqual(called, []);
  });

  it("tests only IGDB when only IGDB keys are entered", async () => {
    const called = setupHost({ igdbClientId: "cid" }, { igdbClientSecret: "csec" });
    const answer = await post(step("extras").test!);
    assert.equal(answer.ok, true);
    assert.match(answer.detail, /IGDB answered/);
    assert.deepEqual(called, ["twitch", "igdb"]);
  });

  it("tests only RetroAchievements when only its key is entered", async () => {
    const called = setupHost({}, { raApiKey: "rakey" });
    const answer = await post(step("extras").test!);
    assert.equal(answer.ok, true);
    assert.match(answer.detail, /RetroAchievements answered/);
    assert.deepEqual(called, ["ra"]);
  });

  it("tests both when both are entered, and fails when either fails", async () => {
    const calledOk = setupHost({ igdbClientId: "cid" }, { igdbClientSecret: "csec", raApiKey: "rakey" });
    const ok = await post(step("extras").test!);
    assert.equal(ok.ok, true);
    assert.match(ok.detail, /IGDB answered.*RetroAchievements answered/);
    assert.deepEqual(calledOk, ["twitch", "igdb", "ra"]);

    clearIgdbState();
    clearRaState();
    setupHost({ igdbClientId: "cid" }, { igdbClientSecret: "csec", raApiKey: "bad" }, true);
    const partial = await post(step("extras").test!);
    assert.equal(partial.ok, false);
    assert.match(partial.detail, /IGDB answered.*RetroAchievements refused/);
  });

  it("keeps the individual integration card test routes intact", () => {
    const integrations = manifest.ether.contributes.integrations as Array<{ key: string; testRoute?: string }>;
    assert.equal(integrations.find((i) => i.key === "igdb")?.testRoute, "/ether/v1/setup/igdb-test");
    assert.equal(integrations.find((i) => i.key === "retroachievements")?.testRoute, "/ether/v1/setup/retroachievements-test");
  });
});

describe("6. Connect a device", () => {
  // Ether's own pairing panel for the RomM adapter (ether#1446, v0.4.2-beta.7: `pairing: {adapter}`,
  // `internal/plugins/setup.go:137-160`; `SetupAdapterPairing` in `web/src/pages/libraries/SetupWizard.tsx`):
  // the owner picks a viewer, approves the code the device shows or makes a one-time code, and the step
  // passes once Ether holds the pairing (`CompleteAdapterSetupPairing`, `setup_pairing.go:176`). The
  // plugin has no route in it.
  it("is Ether's pairing panel for the RomM adapter", () => {
    const device = step("device") as Step & { pairing?: { adapter?: string } };
    const adapter = manifest.ether.contributes.frontendAdapters.find((a: { key: string }) => a.key === "romm");
    assert.deepEqual(device.pairing, { adapter: "romm" });
    assert.ok(adapter.pairingPaths.length > 0, "Ether pairs only an adapter with pairing paths");
    // Ether refuses a pairing step that also has a test, waitFor, action, grant, appToken or link.
    for (const key of ["test", "waitFor", "action", "grant", "appToken", "link", "linkLabel", "testLabel"]) {
      assert.equal((device as unknown as Record<string, unknown>)[key], undefined, key);
    }
  });

  it("comes before every extra that does not help a game download, links Apps in its text, and points at Ether's address", () => {
    const keys = steps.map((s) => s.key);
    for (const later of ["extras", "collections"]) assert.ok(keys.indexOf("device") < keys.indexOf(later), later);
    assert.match(step("device").body, /\[Apps\]\(\/ether\/apps\/plugin:community\.fizzwhirl\.retro-games:romm\)/);
    // Ether shows the real address, path and port included, beside the one-time code (`PairingCodeField`,
    // `showAddress`). The step's text is fixed, so an address in it would be somebody else's.
    assert.match(step("device").body, /press Create one-time code to see the server address/);
    assert.doesNotMatch(step("device").body, /\d+\.\d+\.\d+\.\d+|:\d{2,5}\b/);
    // Grout puts its Port field after the path (`Host.URL`), so the port has to go in Hostname.
    assert.match(step("device").body, /In Grout, set Protocol, put the rest in Hostname and leave Port empty/);
    // Ether lists a device that asks to pair in the step, with Approve (`PairingRequests`), so no code is needed.
    assert.match(step("device").body, /approve the device below, or type the code on it/);
    // Ether cuts a step's text at 300 characters (`internal/plugins/setup.go`).
    assert.ok(step("device").body.length <= 300);
    assert.doesNotMatch(step("device").body, /open Viewers/i);
  });

  it("has no device or app test route of the plugin's", async () => {
    configure({ host: new MemoryHost(), catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
    const deviceResp = await dispatch({ method: "POST", path: "/ether/v1/setup/device/test", body: { step: "device", fields: {} } });
    assert.equal(deviceResp.status, 404);
    const appResp = await dispatch({ method: "POST", path: "/ether/v1/setup/app/test", body: { step: "app", fields: {} } });
    assert.equal(appResp.status, 404);
  });
});

describe("7. Download a game", () => {
  const TETRIS = FIXTURE_GAMES[0]!;
  const TETRIS_FILE = "Tetris (World) (Rev 1).gb";
  const download = (headers: Record<string, string> = {}) =>
    dispatch({ method: "GET", path: `/api/roms/1/content/${encodeURIComponent(TETRIS_FILE)}`, headers });

  /** A host that can stream Tetris from a remembered archive.org copy, so a resolve answers one source. */
  async function hostWithTetris(): Promise<void> {
    const host = new MemoryHost({ limits: { fetchBytes: 1024 } });
    const part = TETRIS.parts[0]!;
    await rememberRemote(host.kv, part.sha1!, { url: "https://archive.org/download/x/t.gb", size: part.size!, identifier: "x", name: TETRIS_FILE, how: "sha1", at: Date.now() });
    configure({ host, catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
  }

  /** Ether's resolve of the item a download ticket names (`core.KindResolveRequest`). */
  async function resolveTetris(): Promise<{ sources: unknown[] }> {
    const { sha1, crc32, size } = TETRIS.parts[0]!;
    const hints = { platformSlug: "gb", parts: [{ rom: TETRIS_FILE, sha1, crc32, size }] };
    const response = await dispatch({
      method: "POST",
      path: "/ether/v1/kinds/platform/resolve",
      headers: { "X-Ether-Deadline": new Date(Date.now() + 5_000).toISOString() },
      body: { item: { id: gameExternalId("gb", TETRIS.id), title: TETRIS.title, hints }, partIndex: 0 },
    });
    return bodyOf(response) as { sources: unknown[] };
  }

  it("does not pass on a download's redirect alone", async () => {
    configure({ host: new MemoryHost(), catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
    assert.equal((await post(step("game").test!)).ok, false);
    assert.equal((await download()).status, 302);
    assert.equal((await post(step("game").test!)).ok, false);
  });

  it("does not pass when Ether's resolve of the asked game finds no source", async () => {
    // Seen on the test instance: a homebrew game's download answered 302, its resolve `sources: []`,
    // and Ether then answered the device 409.
    configure({ host: new MemoryHost(), catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
    assert.equal((await download({ "User-Agent": "Grout/5.4.1.0" })).status, 302);
    assert.deepEqual((await resolveTetris()).sources, []);
    assert.equal((await post(step("game").test!)).ok, false);
  });

  it("passes once Ether's resolve of the asked game answers a source, naming the file and the client", async () => {
    await hostWithTetris();
    assert.equal((await download({ "User-Agent": "Grout/5.4.1.0" })).status, 302);
    const answer = await resolveTetris();
    assert.equal(answer.sources.length, 1, JSON.stringify(answer));
    assert.deepEqual(await post(step("game").test!), { ok: true, detail: `${TETRIS_FILE} is ready for Grout. You are set up.` });
  });

  it("does not count a source found for a game no device asked for", async () => {
    await hostWithTetris();
    const answer = await resolveTetris();
    assert.equal(answer.sources.length, 1, JSON.stringify(answer));
    assert.equal((await post(step("game").test!)).ok, false);
  });

  it("does not count a download that failed", async () => {
    configure({ host: new MemoryHost(), catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
    assert.equal((await dispatch({ method: "GET", path: "/api/roms/99/content/x.gb" })).status, 404);
    assert.equal((await post(step("game").test!)).ok, false);
  });

  it("passes on a play a device reports", async () => {
    configure({ host: new MemoryHost(), catalogue: new InMemoryCatalogue(FIXTURE_GAMES) });
    const headers = { "X-Ether-Viewer": "1" };
    const registered = bodyOf(await dispatch({ method: "POST", path: "/api/devices", headers, body: { name: "Retroid", platform: "android", client: "argosy" } }));
    const beat = await dispatch({ method: "POST", path: "/api/activity/heartbeat", headers, body: { rom_id: 1, device_id: registered.id } });
    assert.equal(beat.status, 200);
    assert.deepEqual(await post(step("game").test!), { ok: true, detail: "A device is playing a game. You are set up." });
  });
});
