// Reading settings.
//
// The bug this file exists for: Ether's settings page does **not** render JSON Schema. It renders a
// flat `fields` array (or `groups`, see below), and `settings.get()` answers those keys flat. A
// schema written as nested `properties` produced one text box per object showing the literal string
// `[object Object]` — no source toggles and nowhere to type an account. Measured in the console at
// v0.40.3.
//
// So every setting is one flat key, read by that key.
//
// The page groups fields when the schema says `groups` (`toFieldGroups` in `plugins/types.ts` reads
// `schema.groups` before `schema.fields`), so the twelve controls are split into sections. The keys
// themselves stay flat — grouping is presentation, and `settings.get()` never sees it.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { LISTED_KINDS } from "../src/sources/release-kinds.ts";
import { PINNED_PLATFORMS } from "../src/sources/pinned.ts";
import { PROGRESS_KEY } from "../src/sources/ingest.ts";
import { ingestable } from "../src/routes/jobs.ts";
import { DEFAULT_REGIONS } from "../src/intake/one-game-one-rom.ts";
import {
  DEFAULT_AI_COLLECTIONS,
  leftOutPlatforms,
  LANGUAGE_CODES,
  REGION_NAMES,
  SETTINGS_KEYS,
  archiveUsername,
  downloadWaitSeconds,
  settingsErrors,
  enabledSources,
  oneGameOneRomSettings,
  readSettings,
} from "../src/settings.ts";
import { MemoryHost } from "../src/testing/memory-host.ts";
import { configure, dispatch } from "../src/plugin.ts";
import { bodyOf } from "./body.ts";

type Field_ = {
  key: string;
  kind: string;
  label: string;
  description?: string;
  placeholder?: string;
  default?: unknown;
  options?: Array<{ value: string; label: string }>;
};

const SCHEMA = JSON.parse(readFileSync(new URL("../../settings.schema.json", import.meta.url), "utf8")) as {
  fields?: Field_[];
  groups?: Array<{ id?: string; title?: string; description?: string; fields: Field_[] }>;
  properties?: unknown;
};

/** Every field in the document, whichever shape it declares. */
const FIELDS: Field_[] = SCHEMA.groups
  ? SCHEMA.groups.flatMap((group) => group.fields)
  : (SCHEMA.fields ?? []);

describe("the settings schema", () => {
  it("declares groups rather than one undifferentiated list", () => {
    // Twelve controls in a single list was the "does not make sense" report: the source toggles,
    // the account, 1G1R and the descriptor JSON all ran together with nothing to separate them.
    assert.ok(Array.isArray(SCHEMA.groups) && SCHEMA.groups.length > 1, "the schema must declare groups");
    assert.equal(SCHEMA.fields, undefined, "declaring both shapes leaves it to the host which one wins");
    assert.equal(SCHEMA.properties, undefined, "nested properties render as text boxes, not controls");
  });

  it("gives every group a title and a field", () => {
    // A group with no title renders as an unlabelled section; an empty one renders as a heading with
    // nothing under it, because the host drops it after mapping and the operator sees a gap.
    for (const group of SCHEMA.groups ?? []) {
      assert.ok((group.title ?? "").length > 0, `group ${group.id ?? "?"} has no title`);
      assert.ok((group.fields ?? []).length > 0, `group ${group.id ?? "?"} has no fields`);
    }
  });

  it("declares each key once, since a repeat would render two controls for one value", () => {
    const keys = FIELDS.map((field) => field.key);
    assert.equal(new Set(keys).size, keys.length, `duplicate key in ${keys.join(", ")}`);
  });

  it("declares no free-form object fields", () => {
    // A field with no `kind` and no properties cannot be rendered as a control, so it becomes a raw
    // JSON box nobody can interpret — the "weird sections with text boxes" report.
    for (const field of FIELDS) {
      assert.ok(typeof field.kind === "string" && field.kind !== "", `${field.key} has no kind`);
      assert.ok(
        // `orderedList` renders as Ether v0.3.16's comma-separated list control (`types.ts` maps it
        // to `list`), and as an ordered picker on a console that has one.
        // `multiSelect` and `rows` draw as pickers and a row editor since v0.4 (`SchemaForm.tsx`).
        ["bool", "text", "secret", "number", "select", "multiSelect", "orderedList", "rows"].includes(field.kind),
        `${field.key} uses kind ${field.kind}, which the console may not render`,
      );
    }
  });

  it("explains every field, because a control with no help text is a guess", () => {
    for (const field of FIELDS) {
      assert.ok((field.description ?? "").length > 0, `${field.key} has no description`);
    }
  });

  it("marks the password as a secret, so it never comes back through settings.get()", () => {
    const password = FIELDS.find((field) => field.key === "archiveOrgPassword");
    assert.ok(password);
    assert.equal(password.kind, "secret");
  });

  it("declares every key the plugin reads, and no other", () => {
    assert.deepEqual(FIELDS.map((field) => field.key).sort(), [...SETTINGS_KEYS].sort());
  });

  it("calls the Internet Archive by one name", () => {
    // "Archive.org" in a label next to "Internet Archive" in the copy reads as two services.
    for (const group of SCHEMA.groups ?? []) {
      assert.doesNotMatch(group.title ?? "", /archive\.org/i);
      for (const field of group.fields) assert.doesNotMatch(field.label, /archive\.org/i, field.key);
    }
  });

  it("gives the email field a placeholder", () => {
    const email = FIELDS.find((field) => field.key === "archiveOrgUsername");
    assert.ok((email?.placeholder ?? "").includes("@"));
  });

  it("offers exactly the kinds of release the catalogue can list, and seeds the ready-made collections", () => {
    const kinds = FIELDS.find((field) => field.key === "listedKinds");
    // Shown most wanted first, so their order is the schema's own; the set is the code's.
    assert.deepEqual((kinds?.options ?? []).map((option) => option.value).sort(), LISTED_KINDS.map((entry) => entry.kind).sort());
    assert.deepEqual([...(kinds?.default as string[])].sort(), LISTED_KINDS.filter((entry) => entry.listed).map((entry) => entry.kind).sort());
    assert.deepEqual(FIELDS.find((field) => field.key === "aiCollections")?.default, DEFAULT_AI_COLLECTIONS);
  });

  it("offers every platform the catalogue can build to leave out, none left out by default, named from the console", async () => {
    // Stored as the platforms left out, not those kept (ADR-0097): a platform a later version adds
    // is in no saved list, so it is kept, while one the owner took out stays out.
    assert.equal(FIELDS.find((field) => field.key === "platforms"), undefined, "the list of kept platforms is gone");
    const leftOut = FIELDS.find((field) => field.key === "platformsLeftOut");
    assert.equal(leftOut?.kind, "multiSelect");
    assert.equal(leftOut?.options, undefined, "asked of /ether/options/platformsLeftOut, whose labels the copy check does not read");
    assert.deepEqual(leftOut?.default, []);
    configure({ host: new MemoryHost() });
    const offered = bodyOf(await dispatch({ method: "GET", path: "/ether/options/platformsLeftOut" })) as Array<{ value: string; label: string }>;
    assert.deepEqual(offered.map((option) => option.value).sort(), ingestable().map((source) => source.slug).sort());
    assert.ok(offered.some((option) => option.value === "3ds" && option.label === "Nintendo 3DS"));
    assert.deepEqual(leftOutPlatforms({}), new Set(), "absent leaves nothing out");
    assert.deepEqual(leftOutPlatforms({ platformsLeftOut: ["gb", "nes"] }), new Set(["gb", "nes"]));
    assert.deepEqual(leftOutPlatforms({ platformsLeftOut: "gb, nes" }), new Set(["gb", "nes"]), "the drawer may save one comma-separated string");
    assert.match(settingsErrors({ platformsLeftOut: 3 }).platformsLeftOut ?? "", /^Choose platforms/);
  });

  it("keeps a platform added after the owner saved their choice, and keeps out the one they took out", () => {
    // DOS was added after owners had saved a list of kept platforms, and was in none of them.
    const saved = { platformsLeftOut: ["gb"] };
    const kept = ingestable(leftOutPlatforms(saved)).map((source) => source.slug);
    assert.ok(kept.includes("dos"), "a platform the saved choice never saw is kept");
    assert.ok(!kept.includes("gb"), "a platform the owner took out stays out");
    assert.equal(kept.length, ingestable().length - 1);
  });

  it("asks Ether's indexers for the ones to leave out, rather than a typed name", () => {
    const skip = FIELDS.find((field) => field.key === "indexerSkip");
    assert.equal(skip?.kind, "multiSelect");
    assert.equal(skip?.options, undefined, "no fixed options, so the console asks /ether/options/indexerSkip");
  });

  it("offers exactly the regions and languages titles are parsed with", () => {
    // The options are what a picker shows; a name the parser does not know would be a choice that
    // silently does nothing.
    const regions = FIELDS.find((field) => field.key === "oneGameOneRomRegionOrder");
    const languages = FIELDS.find((field) => field.key === "oneGameOneRomLanguages");
    assert.equal(regions?.kind, "orderedList");
    assert.equal(languages?.kind, "multiSelect", "a set of languages read, not an order");
    assert.deepEqual((regions?.options ?? []).map((option) => option.value).sort(), [...REGION_NAMES].sort());
    assert.deepEqual((languages?.options ?? []).map((option) => option.value).sort(), [...LANGUAGE_CODES].sort());
    // Every region to start with, so the owner only reorders; English read to start with.
    assert.deepEqual(regions?.default, [...DEFAULT_REGIONS]);
    assert.deepEqual(languages?.default, ["En"]);
  });
});

describe("reading flat settings", () => {
  it("reads the source toggles", () => {
    assert.deepEqual(enabledSources({ sourceArchiveOrg: true, sourceMinerva: false, sourceRRoms: false }), [
      "archive_org",
      "nopaystation",
      "tic80",
    ]);
  });

  it("treats an absent toggle as on", () => {
    // A host that drops defaults would otherwise silently disable everything but archive.org.
    // In the order the toggles are declared, which is the order the page shows.
    assert.deepEqual(enabledSources({}), ["archive_org", "rroms", "nopaystation", "tic80", "minerva"]);
  });

  it("ignores keys that are not one of its toggles", () => {
    assert.deepEqual(enabledSources({ sourceOpenDirectory: true, sourceMagnetList: true }), [
      "archive_org",
      "rroms",
      "nopaystation",
      "tic80",
      "minerva",
    ]);
  });

  it("reads the account field", () => {
    assert.equal(archiveUsername({ archiveOrgUsername: " me@example.com " }), "me@example.com");
    assert.equal(archiveUsername({}), "");
  });
});

describe("the 1G1R block", () => {
  it("shows its choices only while One release per game is on (visibleWhen, Ether v0.4.1)", () => {
    for (const key of ["oneGameOneRomRegionOrder", "oneGameOneRomLanguages", "oneGameOneRomReadableOnly", "oneGameOneRomPreferOfficial", "oneGameOneRomPreferComplete"]) {
      const field = FIELDS.find((candidate) => candidate.key === key) as { visibleWhen?: unknown } | undefined;
      assert.deepEqual(field?.visibleWhen, { key: "oneGameOneRomEnabled", equals: true }, key);
    }
  });


  it("rebuilds the nested shape the selector reads from the list fields", () => {
    // The selector takes `{oneGameOneRom: {enabled, regions, languages}}`; the flattening is a
    // presentation concern and must not leak into the ranking.
    assert.deepEqual(
      oneGameOneRomSettings({
        oneGameOneRomEnabled: true,
        oneGameOneRomRegionOrder: ["USA", " Japan ", ""],
        oneGameOneRomLanguages: ["En"],
      }),
      { enabled: true, readableOnly: undefined, preferOfficial: undefined, preferComplete: undefined, regions: ["USA", "Japan"], languages: ["En"], listed: ["fix", "translation"] },
    );
  });

  it("tolerates a list field that arrives as text", () => {
    assert.deepEqual(oneGameOneRomSettings({ oneGameOneRomRegionOrder: "USA, UK" }).regions, ["USA", "UK"]);
  });
});

describe("readSettings", () => {
  it("tolerates a host with no settings at all", async () => {
    assert.deepEqual(await readSettings({}), {});
  });

  it("tolerates a host that throws, and one that answers nonsense", async () => {
    assert.deepEqual(await readSettings({ settings: { get: () => { throw new Error("no"); } } }), {});
    assert.deepEqual(await readSettings({ settings: { get: () => "nope" } }), {});
    assert.deepEqual(await readSettings({ settings: { get: () => [1, 2] } }), {});
  });
});

describe("the console Test button", () => {
  it("answers Ether's {ok, message, details} shape, not an envelope", async () => {
    // `Manager.Test` unmarshals the body straight into `TestResult`. While `/ether/test` was missing
    // from `PARSED_BY_ETHER` the body arrived as a JSON *string*, the unmarshal failed, and the
    // button said "Something went wrong" for a route that was answering correctly.
    const host = new MemoryHost();
    configure({ host });
    const response = await dispatch({ method: "POST", path: "/ether/test", body: {} });
    assert.equal(response.status, 200);
    const body = response.body as unknown;
    assert.equal(typeof body, "object", "the body must be an object, not a JSON string");
    const shaped = body as { ok?: unknown; message?: unknown; details?: unknown };
    assert.equal(typeof shaped.ok, "boolean");
    assert.equal(typeof shaped.message, "string");
    assert.ok(Array.isArray(shaped.details), "details is a list of facts an operator can act on");
  });

  // The console draws `message` alone (`PluginSetup.tsx`), so whatever the owner should know is in it.
  const pressed = async (host: MemoryHost): Promise<{ ok: boolean; message: string; details: string[] }> => {
    configure({ host });
    return bodyOf(await dispatch({ method: "POST", path: "/ether/test", body: {} }));
  };
  /** A host whose owner kept only Game Boy, in this state. */
  const standing = async (state: "ingested" | "failed"): Promise<MemoryHost> => {
    const host = new MemoryHost();
    host.settings.get = () => ({ platformsLeftOut: PINNED_PLATFORMS.map((platform) => platform.slug).filter((slug) => slug !== "gb") });
    await host.kv.put(PROGRESS_KEY, JSON.stringify({ platforms: { gb: { state, games: 1, detail: "the list answered 503" } } }));
    return host;
  };

  it("says in its message when nothing is built, when no source is on, and when a platform failed", async () => {
    assert.deepEqual(await pressed(new MemoryHost()).then(({ ok, message }) => [ok, message]), [
      true,
      "Working. The catalogue is not built yet: press Build the catalogue on the Game catalogue page.",
    ]);
    const off = new MemoryHost();
    off.settings.get = () => ({ sourceArchiveOrg: false, sourceRRoms: false, sourceNoPayStation: false, sourceTic80: false, sourceMinerva: false });
    const none = await pressed(off);
    assert.equal(none.ok, false);
    assert.match(none.message, /^Every source is turned off/);
    const without = new MemoryHost();
    without.settings.get = () => ({ platformsLeftOut: ["ps3", "tic-80"] });
    assert.deepEqual((await pressed(without)).details[0], "Sources on: archive_org, rroms, minerva.", "not the sources of platforms left out");
    assert.equal((await pressed(await standing("failed"))).message, "Working, but Game Boy could not be imported. The Game catalogue page says why.");
    const adding = await standing("ingested");
    assert.equal((await pressed(adding)).message, "Working. 0 games on 0 of 1 platform so far.", "imported, and on no device until it is published");
    await adding.kv.put("idx:v1:meta", JSON.stringify({ platforms: { gb: { games: 1 } } }));
    await adding.kv.put("publish:v1:gb", JSON.stringify({ ids: ["game.gb.1"], games: 1, at: "" }));
    assert.equal((await pressed(adding)).message, "Working. 1 game on 1 platform.");
  });

  it("does no network work, because this route has no promoted deadline", async () => {
    // The same lesson `maintainJob` documents: a route without a granted deadline that fetches is a
    // route that fails under the default unit budget.
    const host = new MemoryHost();
    configure({ host });
    await dispatch({ method: "POST", path: "/ether/test", body: {} });
    assert.equal(host.requests.length, 0, `it made ${host.requests.length} request(s)`);
  });
});

describe("validating proposed settings (/ether/configure)", () => {
  // Ether posts the settings page's values here and stores them only when `errors` is empty. This
  // used to check an older nested shape the page no longer sends, so nothing an operator edits was
  // ever validated.
  async function errorsFor(settings: Record<string, unknown>): Promise<Record<string, string>> {
    configure({ host: new MemoryHost() });
    const response = await dispatch({ method: "POST", path: "/ether/configure", body: JSON.stringify(settings) });
    return (bodyOf(response) as { errors: Record<string, string> }).errors;
  }

  it("accepts what the settings page saves", async () => {
    assert.deepEqual(
      await errorsFor({
        sourceArchiveOrg: true,
        sourceRRoms: false,
        oneGameOneRomEnabled: true,
        oneGameOneRomRegionOrder: ["USA", "Europe"],
        archiveOrgUsername: "me@example.com",
        archiveOrgPassword: "secret",
      }),
      {},
    );
  });

  it("refuses a toggle that is not on or off", async () => {
    assert.deepEqual(await errorsFor({ sourceMinerva: "yes" }), { sourceMinerva: "Turn this on or off." });
  });

  it("refuses an account email that is not one, or one with an empty password", async () => {
    assert.equal((await errorsFor({ archiveOrgUsername: "nobody" })).archiveOrgUsername, "Enter an email address.");
    assert.ok((await errorsFor({ archiveOrgUsername: "me@example.com", archiveOrgPassword: "" })).archiveOrgPassword);
  });

  it("accepts the list fields, in any case", async () => {
    assert.deepEqual(
      await errorsFor({ oneGameOneRomRegionOrder: ["usa", "Europe", "Hong Kong"], oneGameOneRomLanguages: ["en", "Fr"] }),
      {},
    );
  });

  it("names a region or language it does not know, instead of ignoring it", async () => {
    const errors = await errorsFor({ oneGameOneRomRegionOrder: ["US", "Europe"], oneGameOneRomLanguages: ["English", "Xx"] });
    assert.match(errors.oneGameOneRomRegionOrder ?? "", /^US is not a region this plugin knows\. Use names such as USA/);
    assert.match(errors.oneGameOneRomLanguages ?? "", /^English, Xx are not language codes this plugin knows\. Use codes such as En/);
    assert.equal((await errorsFor({ oneGameOneRomRegionOrder: 3 })).oneGameOneRomRegionOrder, "Choose from the list.");
  });

  it("refuses a RetroAchievements key that is not one, and keys that are not text", async () => {
    assert.match((await errorsFor({ raApiKey: "hunter2" })).raApiKey ?? "", /32-character web API key/);
    assert.equal((await errorsFor({ raApiKey: "a".repeat(32) })).raApiKey, undefined);
    assert.equal((await errorsFor({ raApiKey: "" })).raApiKey, undefined, "empty clears it");
    assert.equal((await errorsFor({ igdbClientSecret: 5 })).igdbClientSecret, "Enter text.");
  });

  it("does not demand a password Ether withholds as a saved secret", async () => {
    // A secret is not sent back; an absent password with an email is an unchanged one.
    assert.deepEqual(await errorsFor({ archiveOrgUsername: "me@example.com" }), {});
  });
});

describe("answers Ether parses itself", () => {
  // Ether reads these with a plain `json.Unmarshal` into its own struct (`install.go`, `setup.go`). A
  // stringified body failed that parse: both setup Test buttons always reported failure with no
  // message, and the settings page never showed a validation error. Measured live on v0.3.16/17.
  for (const path of ["/ether/test", "/ether/configure", "/ether/v1/setup/catalogue/test", "/ether/v1/setup/account/test"]) {
    it(`${path} answers an object body, not a JSON string`, async () => {
      configure({ host: new MemoryHost() });
      const response = await dispatch({ method: "POST", path, body: path === "/ether/configure" ? { archiveOrgUsername: "nope" } : {} });
      assert.equal(response.status, 200);
      assert.equal(typeof response.body, "object", `${path} body is ${typeof response.body}`);
    });
  }
});

describe("the download wait", () => {
  it("is thirty minutes by default, whole minutes from 0 to 30 otherwise", () => {
    assert.equal(downloadWaitSeconds({}), 1800);
    assert.equal(downloadWaitSeconds({ downloadWaitMinutes: 1 }), 60);
    assert.equal(downloadWaitSeconds({ downloadWaitMinutes: 0 }), 0);
    // A value configure would refuse reads as the default, by the same rule, never as a near miss.
    assert.equal(downloadWaitSeconds({ downloadWaitMinutes: 90 }), 1800);
    assert.equal(downloadWaitSeconds({ downloadWaitMinutes: 0.5 }), 1800);
    assert.equal(downloadWaitSeconds({ downloadWaitMinutes: -1 }), 1800);
    assert.equal(downloadWaitSeconds({ downloadWaitMinutes: "soon" }), 1800);
  });

  it("is refused at configure when it is not a whole number of minutes from 0 to 30", () => {
    assert.equal(settingsErrors({ downloadWaitMinutes: 15 }).downloadWaitMinutes, undefined);
    assert.match(settingsErrors({ downloadWaitMinutes: 31 }).downloadWaitMinutes ?? "", /0 to 30/);
    assert.match(settingsErrors({ downloadWaitMinutes: 1.5 }).downloadWaitMinutes ?? "", /0 to 30/);
    assert.match(settingsErrors({ downloadWaitMinutes: "5" }).downloadWaitMinutes ?? "", /0 to 30/);
  });
});
