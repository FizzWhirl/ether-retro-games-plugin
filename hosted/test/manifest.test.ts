// The hosted package manifest, and the limits it asks the host for.
//
// Two things are checked: that the file on disk still matches what the emitter
// would produce from the repository's manifest (so the shared half cannot drift),
// and that the limits are a request rather than a demand — every one of them has to
// be a value the owner's ceiling can clamp, and the heap has to be *asked for*,
// because the default stays 32 MiB however generous the ceiling is.

import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";

import { PLUGIN_ID, KIND_KEY, TEMPORARY_KIND_KEY } from "../src/library.ts";

interface Limits {
  memoryBytes?: number;
  deadline?: string;
  unitBudget?: number;
  fetchBytes?: number;
  archiveMemberBytes?: number;
  archiveExpandedBytes?: number;
  archiveMembers?: number;
}

function pluginManifest(): {
  id: string;
  ether: {
    runtime: { kind: string; entry?: string; module?: string; limits?: Limits };
    permissions: { network: string[] };
    contributes: {
      mediaKinds: Array<{ key: string }>;
      frontendAdapters: unknown[];
      setup?: { steps?: Array<{ key: string; hint?: string; required?: boolean }> };
    };
    sidecar?: unknown;
  };
} {
  return JSON.parse(readFileSync(new URL("../../manifest.json", import.meta.url), "utf8"));
}

const hosted = pluginManifest();

describe("the runtime block", () => {
  it("is hosted, with an entry file that exists and no sidecar", () => {
    assert.equal(hosted.ether.runtime.kind, "hosted");
    // `entry` is a **Compiled JS file** — the schema says so, and Ether's own example is
    // `main.js`. An earlier version of this manifest named `src/plugin.ts` on the belief that
    // Ether compiles the entry itself; nothing in `docs/upstream/` verified that, so the entry
    // is the bundle `hosted/scripts/build.mjs` writes.
    const entry = hosted.ether.runtime.entry ?? "";
    assert.match(entry, /\.js$/, "the entry must be JavaScript");
    assert.equal(hosted.ether.runtime.module, undefined, "entry xor module");
    assert.equal(hosted.ether.sidecar, undefined, "a hosted package has no sidecar command");

    // And the file it names has to be there, or the plugin installs and then loads nothing.
    const bundled = new URL(`../../${entry}`, import.meta.url);
    assert.ok(existsSync(bundled), `${entry} does not exist; run npm run build`);
  });

  it("asks for the Ether release CI checks it against, so an older Ether refuses the install", () => {
    // `minEther` is compared with the running Ether's version at install (`CheckMinEther`,
    // `internal/plugins/manifest.go`), and `.github/ether-release` is the release whose
    // `ether plugin check` CI runs. The plugin calls host features only that release has
    // (ADR-0084: the public heartbeat and code length of v0.4.1-beta.1; ADR-0088: media tickets under
    // the adapter's mount, v0.4.1-beta.4; ADR-0089: v0.4.1, settings saved only once accepted; ADR-0122:
    // v0.4.2, a ZIP member alone and the setup's adapter pairing; an older Ether refuses the
    // `pairing: {adapter}` step at install), so the two name the same version.
    const floor = readFileSync(new URL("../../.github/ether-release", import.meta.url), "utf8").trim();
    const { minEther } = hosted as { minEther?: string };
    assert.equal(minEther, "0.4.2");
    assert.equal(`v${minEther}`, floor);
  });

  it("declares the id the cache namespace is derived from", () => {
    // `LIBRARY_KEY` is a literal, and `fetchToCache` is refused for a key that is
    // not one of our own kinds. If these ever disagree, every cache write fails.
    assert.equal(hosted.id, PLUGIN_ID);
    const kinds = hosted.ether.contributes.mediaKinds.map((kind) => kind.key);
    assert.ok(kinds.includes(KIND_KEY), `mediaKinds must include ${KIND_KEY}`);
  });

  it("declares no temporaries kind, which Ether would keep for ever (ADR-0028)", () => {
    // Declaring one is permanent (`ValidateMediaKindsUpgrade` refuses an upgrade that drops it), so
    // the owner chose to wait for ether#631. The library kind stays first either way, because
    // `archive.extract` with no key and no source library defaults to the first kind.
    const kinds = hosted.ether.contributes.mediaKinds as Array<{ key: string; library?: unknown }>;
    assert.equal(kinds[0]!.key, KIND_KEY);
    assert.equal(kinds.find((kind) => kind.key === TEMPORARY_KIND_KEY), undefined);
  });
});

describe("the limits the plugin asks for", () => {
  const limits = hosted.ether.runtime.limits ?? {};
  // Powers of two, written as exponentiation: `4 << 30` overflows JavaScript's
  // 32-bit bitwise range and evaluates to 0, which would make every upper bound
  // below silently vacuous.
  const MiB = 1024 ** 2;
  const GiB = 1024 ** 3;

  it("asks for a heap, because the default is 32 MiB regardless of the ceiling", () => {
    assert.ok((limits.memoryBytes ?? 0) >= 128 * MiB, "a catalogue does not fit in the default");
    // The wasm32 maximum the host clamps to. Asking for more is a mistake, not a
    // request, so it would be silently reduced rather than honoured.
    assert.ok((limits.memoryBytes ?? 0) <= 4 * GiB);
  });

  it("asks only the limits it has a reason to lower or cannot do without (ADR-0065)", () => {
    // Ether grants the smaller of the owner's ceiling and the manifest's request, so any other key
    // here is a ceiling of our own making: 8 GiB a download and 2 h a job both were. A new key
    // needs its reason in `src/limits.ts` and its name in this list.
    const asked = Object.keys(limits).sort();
    assert.deepEqual(asked, ["archiveMembers", "memoryBytes", "poolSize", "unitBudget"], "an asked limit only lowers the owner's");
  });

  it("asks no deadline, so a job runs to the owner's (ADR-0065)", () => {
    assert.equal(limits.deadline, undefined, "2 h of our own ended a 14.3 GiB download at 98.8%");
  });

  it("keeps every archive ceiling inside what the host will accept", () => {
    // Defaults: 8 GiB fetch and member, 32 GiB expanded, 65,535 members. Byte caps are not
    // reservations, so asking far above measured use is free; asking above a ceiling is
    // pointless because the grant is `min(ceiling, request)`.
    //
    // Members is the exception and it is deliberate. That same `min` means a request *below*
    // the ceiling becomes a ceiling of our own making: an operator who raised the limit in
    // the console would see no change and nothing would say why. So it asks for 1,000,000 —
    // the largest request the host accepts (`ArchiveMembers > 1000000` is refused) — and the
    // host decides. See `src/limits.ts`.
    // The byte limits are left to the owner (ADR-0065): a figure here would only lower theirs.
    assert.equal(limits.fetchBytes, undefined);
    assert.equal(limits.archiveMemberBytes, undefined);
    assert.equal(limits.archiveExpandedBytes, undefined);
    assert.ok(
      (limits.archiveMembers ?? 0) <= 1_000_000,
      "the host refuses a request above one million members",
    );
  });

  it("declares enough members for the largest dump we actually read", () => {
    // Measured from the Amiga dump's own central directory
    // (`hasheous.org/api/v1/Dumps/platforms/Commodore%20Amiga.zip`): **42,919**
    // members, a 3.24 MiB central directory and 1.36 MiB of names.
    //
    // At 32,768 the host refused the whole dump — "plugins: ZIP directory exceeds
    // owner limits or has unsupported layout" — so the platform reported zero
    // games and was the one failure in an otherwise complete build. Measured, not
    // guessed: raising the grant is sufficient on its own, because the directory
    // and name bytes are far inside the 48 MiB that the same grant scales
    // `directoryCap` to, and `count > ArchiveMembers` was the only term tripped.
    assert.ok(
      (limits.archiveMembers ?? 0) >= 42_919,
      "the Amiga dump has 42,919 members, and a smaller grant refuses it whole",
    );
  });

  it("names every host an install contacts", () => {
    // A permission that is missing is not a warning at runtime: the fetch is refused, and the
    // feature looks broken with no clue why. Each of these is a call site, not a guess.
    const network = hosted.ether.permissions.network;
    for (const [host, source] of [
      ["raw.githubusercontent.com", "MAME and libretro DATs"],
      ["hasheous.org", "platform dumps"],
      ["*.archive.org", "download and search hosts"],
      ["nopaystation.com", "an optional provider"],
      ["tic80.com", "TIC-80 carts, an optional provider"],
      ["*.dl.playstation.net", "PSN packages NoPayStation links to"],
    ] as const) {
      assert.ok(network.includes(host), `${host} (${source}) is missing`);
    }
    // LaunchBox's and libretro's images are fetched by clients from the URLs the plugin hands out.
    for (const host of ["images.launchbox-app.com", "thumbnails.libretro.com"]) assert.ok(!network.includes(host), `${host} is asked for and never contacted`);
  });

  it("allows an archive member large enough for the games database", () => {
    // LaunchBox's `Metadata.xml` is 520,275,915 bytes (496 MiB). The limit was 256 MiB, so the
    // host would have refused the member and the whole metadata feature would have failed at
    // runtime — with every test passing, because the fixture archive is a few hundred bytes.
    // Not asked since ADR-0065: Ether's default, 8 GiB, applies unless the owner lowers it.
    assert.equal(hosted.ether.runtime.limits?.archiveMemberBytes, undefined);
  });

  it("declares the frontend adapter Grout talks to", () => {
    assert.equal(hosted.ether.contributes.frontendAdapters.length, 1);
  });
});

describe("the schedule", () => {
  it("calls the route that starts the maintenance job", () => {
    // Since Ether v0.3.15 a scheduled `{job}` reply runs as a background job, off the scheduler's
    // pass (ether#589). The schedule therefore calls a route that only answers `{job}`; pointing it
    // at the job route itself would run one slice synchronously and start nothing.
    const manifest = JSON.parse(
      readFileSync(new URL("../../manifest.json", import.meta.url), "utf8"),
    ) as {
      schedule?: unknown;
      ether: { schedule: Array<{ call: string; every: string }> };
    };
    // Ether reads `ether.schedule` (`internal/plugins/events.go` iterates
    // `r.Manifest.Ether.Schedule`). A top-level `schedule` is not in the schema and is silently
    // ignored — which is exactly what happened once: a top-level `schedule` was edited instead, and
    // every tick kept hitting the old route for an hour.
    assert.equal(manifest.schedule, undefined, "schedule belongs under `ether`, not at the top");
    const schedule = manifest.ether.schedule;
    assert.equal(schedule.length, 1, "one heartbeat, so a missed tick has one cause");
    assert.equal(schedule[0]!.call, "/ether/schedule/maintain");
    // Ether rejects anything shorter than fifteen minutes (`internal/plugins/manifest.go`).
    assert.equal(schedule[0]!.every, "15m");
  });

  it("keeps each maintenance slice short, so progress moves and a cancel lands", async () => {
    // A job call gets the granted 2 h, so the slice length is the plugin's own choice: short enough
    // that the progress line moves and a cancel takes effect between slices.
    const { MAINTAIN_JOB_BUDGET_MS } = await import("../src/intake/maintain.ts");
    assert.ok(MAINTAIN_JOB_BUDGET_MS < 15 * 60 * 1000, `MAINTAIN_JOB_BUDGET_MS is ${MAINTAIN_JOB_BUDGET_MS}`);
  });
});

describe("the setup steps", () => {
  it("declares none as required, because a required step gates playback", () => {
    // **`IsPluginLibraryActive` returns false while a required setup step is neither `ok` nor
    // `skipped`** (`plugins.SetupBlockers`), and `loadAuthorized` answers `ErrNotFound` for an
    // inactive library. The media route renders that as "the item is not in a library this viewer
    // can open" — so a required step nobody has pressed "Test" on blocks *every download* while
    // the catalogue browses perfectly.
    //
    // Measured on a live install: `plugins_setup` had no rows at all, so the `catalogue` step read
    // as unset, the library was inactive, and every `/api/roms/{id}/content/...` 404'd after
    // minting a valid ticket. Nothing in this plugin asks an operator to answer a question, so no
    // step here has any business being required.
    const setup = hosted.ether.contributes?.setup;
    if (setup === undefined) return;
    const required = (setup.steps ?? []).filter((step: { required?: boolean }) => step.required === true).map((step: { key: string }) => step.key);
    assert.deepEqual(required, [], `these steps would block playback until tested: ${required.join(", ")}`);
  });

  it("keeps every hint to one short sentence, because Ether counts each period", () => {
    // A hostname in a hint fails install with "must be one sentence": every `.` is a break.
    for (const step of hosted.ether.contributes.setup?.steps ?? []) {
      // v0.4.0's steps carry a title and body instead (`test/guided-setup.test.ts`); a hint is optional.
      if (step.hint === undefined) continue;
      assert.ok(step.hint.length <= 120, `${step.key}: hint is ${step.hint.length} characters`);
      const periods = (step.hint.match(/\./g) ?? []).length;
      assert.ok(periods <= 1, `${step.key}: hint has ${periods} periods`);
    }
  });
});

describe("the owner page", () => {
  it("is declared, and its route is one this plugin actually serves", async () => {
    // Ether renders a page only if `contributes.pages` names it, and the schema is unforgiving:
    // `key` must be a simple key, `label` at most 40 characters, `route` a plugin path.
    // `internal/plugins/manifest.go` enforces each of those separately.
    const manifest = JSON.parse(
      readFileSync(new URL("../../manifest.json", import.meta.url), "utf8"),
    ) as {
      ether: { contributes: { pages?: Array<{ key: string; label: string; route: string }> } };
    };
    const pages = manifest.ether.contributes.pages ?? [];
    assert.equal(pages.length, 1, "one page, so an owner has one place to look");
    const page = pages[0]!;
    assert.match(page.key, /^[a-z0-9][a-z0-9_-]*$/i, `key ${page.key}`);
    assert.ok(page.label.length <= 40, `label is ${page.label.length} characters`);
    assert.ok(page.route.startsWith("/ether/view/"), page.route);

    // And the route has to answer with a document Ether will accept. `MemoryHost` is enough:
    // the document is built from KV counters that a fresh store reports as zero.
    const { MemoryHost } = await import("../src/testing/memory-host.ts");
    const { configure, dispatch } = await import("../src/plugin.ts");
    configure({ host: new MemoryHost() });
    const response = await dispatch({ method: "GET", path: page.route });
    assert.equal(response.status, 200);
    // An object body, not a JSON string: `Manager.handleView` parses the body straight into
    // `{spec, data}`, so a stringified document is reported as `502 invalid_view` even though
    // `viewspec.ValidatePlugin` accepts it.
    assert.equal(typeof response.body, "object", "the page body must not be stringified");
    const body = response.body as unknown as { spec?: { specVersion?: number } };
    assert.equal(body.spec?.specVersion, 1, "Ether only reads ViewSpec v1");
  });
});

describe("the page's user-visible strings", () => {
  /**
   * Ether's kit rejects a literal in any user-visible property of a declared page
   * (`internal/plugins/kit/check.go`, `userVisibleSpecFields`), and rejects a `$t:` key that the
   * manifest does not declare in `ether.strings.en`.
   *
   * This rule only fires once a page is *declared*, so it appeared at install time and reported
   * `GET /ether/view/catalogue returned status 500` — which reads like a server fault, not a copy
   * rule. Checking it here means the next attempt fails a test instead of an install.
   */
  const USER_VISIBLE = new Set([
    "title",
    "description",
    "label",
    "header",
    "content",
    "text",
    "searchPlaceholder",
    "placeholder",
    "submitLabel",
    "openLabel",
    "empty",
  ]);
  /** Ether caps labels at 40 characters and everything else at 80. */
  const LABEL_MAX = 40;
  const OTHER_MAX = 80;

  it("uses a $t: key for every one, and declares each key", async () => {
    const manifest = JSON.parse(
      readFileSync(new URL("../../manifest.json", import.meta.url), "utf8"),
    ) as { ether: { strings?: { en?: Record<string, string> } } };
    const strings = manifest.ether.strings?.en ?? {};
    assert.ok(Object.keys(strings).length > 0, "a declared page needs strings");

    const { PAGE_TABS, cataloguePage, emptyPage } = await import("../src/page.ts");
    // Each tab's document, since a page sends one tab at a time.
    const doc = { spec: PAGE_TABS.map((tab) => cataloguePage({ ...emptyPage(tab), advice: [{ id: "device" }] }).spec) };

    const problems: string[] = [];
    const walk = (node: unknown, path: string): void => {
      if (Array.isArray(node)) {
        node.forEach((child, index) => walk(child, `${path}[${index}]`));
        return;
      }
      if (node === null || typeof node !== "object") return;
      for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
        const here = path === "" ? key : `${path}.${key}`;
        if (typeof value === "string" && USER_VISIBLE.has(key)) {
          if (!value.startsWith("$t:")) {
            problems.push(`${here} is a literal: ${JSON.stringify(value)}`);
          } else {
            const name = value.slice(3);
            if (!(name in strings)) problems.push(`${here} uses undeclared key ${name}`);
            const max = key === "label" || key === "header" ? LABEL_MAX : OTHER_MAX;
            const text = strings[name] ?? "";
            if (text.length > max) problems.push(`${name} is ${text.length} characters (max ${max})`);
            if (/[—–!]/.test(text)) problems.push(`${name} contains an em dash, en dash or bang`);
            if (/\b(simply|just|easily)\b/i.test(text)) {
              problems.push(`${name} uses a word Ether's copy linter rejects`);
            }
          }
        }
        walk(value, here);
      }
    };
    walk(doc.spec, "");
    assert.deepEqual(problems, []);
  });
});
