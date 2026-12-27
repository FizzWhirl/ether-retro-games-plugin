# Should the plugin declare Ether's content integrations? (2026-12-08)

**Adopted as recommended in [ADR-0079](../adr/0079-metadata-services-as-integrations.md)** (0.60.56,
v0.3.35): the three enrichment entries, without logos or test routes. Open question 1 was answered
live there.

*A decision document. Read-only: no code, manifest or settings changed, nothing installed, and the
test Ether was not called. Every claim about Ether was read in its source; line numbers are at
**v0.3.32** (`28389ea30`, shallow clone in `~/.ether-test/src/ether-v0.3.32`) unless another tag is
named. Anything not read in source is marked **inferred** or **untested**. Nothing here has been run
on a live Ether.*

## Summary and recommendation

**Adopt later, and only in part.** When the pin next moves (to v0.3.33 or later, for its own reasons),
declare **enrichment** integrations for the three metadata services the plugin can turn off without
losing games: LaunchBox, OpenVGDB and the libretro box art. Do **not** declare the DAT catalogue as a
catalogue integration, do **not** add `library.catalogueField`, and keep the **Internet Archive
account** as the plugin's setup step. Sources (Internet Archive, r-Roms, NoPayStation, Minerva,
indexers) do not fit either role and stay in the plugin's own settings.

The reasons, briefly:

- **The feature is in v0.3.30, not v0.3.32.** `cac1bbfec` and `7097c26fe` are both ancestors of the
  v0.3.30 tag and not of the pin `d4e67b45d` (checked with `gh api …/compare`). The supported floor
  (`.github/ether-release`: v0.3.30) need not rise; the **pin** must move. v0.3.33 is the better
  target: before it the Integrations drawer renders a plugin's fields raw, without the settings
  schema's labels and options (see "Versions" below).
- **The catalogue side costs a lot and buys this plugin little.** Choosing catalogues per library
  works only through `library.catalogueField`, which means rewriting all ~110,000 items, every
  platform's `updated_at` moving (so Argosy re-reads the whole library), and a filter that turns
  Ether's visibility check from passive to active on every `kinds.visible` call the RomM routes
  make. The plugin has one catalogue and one library, so there is nothing to choose between.
- **The Internet Archive account fits neither role.** As an `enrichment` entry it would sit under
  *Metadata*, its Test button could only say pass or fail (Ether drops the plugin's message), and the
  setup step could no longer save it. What it would gain (environment-variable configuration, a card
  beside TMDB) is worth an upstream request for an *account* or *source* role, not a misfiled card.
- **Enrichment cards are cheap and honest.** They are TMDB-like cards under *Metadata*, each with an
  on/off switch, a status badge and an optional Test button, and they leave the plugin's catalogue
  card and library exactly as they are.

## How the feature works (Ether v0.3.32)

### The declaration and install-time checks

`ether.contributes.integrations`, validated by `validateContentIntegrations`
(`internal/plugins/content_integrations.go:35-100`) and `validateIntegrationFiles` (`:102-123`, called
from `install.go:428`):

| Field | Rule | Where |
| --- | --- | --- |
| count | at most 32 | `:36-38` |
| `key` | lowercase letter first, then lowercase, digits, `-` (`validViewJobName`, `action_jobs.go:468-476`); ≤ 32; unique | `:49-52` |
| `label`, `description` | ≤ 40 and ≤ 160, through the label lint | `:53-54` |
| `role` | `catalog` or `enrichment` | `:55-57` |
| `mediaKinds` | non-empty, only this plugin's kinds | `:58-60` |
| `defaultEnabled` | refused with `requiredFields` | `:61-63` |
| `local` | only a `catalog` that is `defaultEnabled`, with no fields and no `testRoute` | `:64-66` |
| `testRoute` | `/ether/v1/setup/<name>`, `<name>` one segment in the job-name shape | `:67-72` |
| `job` | `catalog` only, `/ether/job/<name>` | `:73-78` |
| `logo` | package-relative, must exist in the package | `:79-81`, `:113-115` |
| `requiredFields` + `settings` | ≤ 24 keys, each a field of the plugin's settings schema | `:82-84`, `:116-120` |
| `mediaKinds[].library.catalogueField` | an indexed `string`/`strings` field of that kind, and the kind must have a `catalog` integration | `:86-98`; `contract.go:688` |

One consequence for this plugin: its setup routes are two segments (`/ether/v1/setup/account/test`),
which `testRoute` refuses. An integration test needs a new one-segment route.

### Fields, secrets and the settings drawer

- **The fields move, they are not duplicated.** `publicPluginSettings` (`:455-492`, applied to the
  Plugins page's settings at `http.go:818-820`) removes every integration-owned field and every
  `integration.<key>.enabled` from the drawer's schema and values. It prunes fields, not groups
  (`:469-479`), so a group that held only those fields is left behind empty.
- **The drawer and the setup wizard cannot change them.** The ordinary save (`Configure`,
  `install.go:1407`) drops owned keys from what it is given and keeps the stored values
  (`install.go:1423-1437`). The setup wizard saves through that same `Configure`
  (`libraries_console.go:2088`; the wizard sends the step's fields, `web/src/pages/libraries/SetupWizard.tsx:159-163`).
  So **a setup step that lists an integration's fields silently loses what the owner types**,
  although the step's test still reads the stored values (`setup.go:243-251`).
- **Saving from the Integrations page** goes through `PUT /plugins/{id}/content-integrations/{key}`
  (`http.go:46`, handler `:363-453`): only that integration's fields are accepted, environment-locked
  ones are refused (`:416-421`), enabling is refused while a required field is empty (`:428-439`),
  and the merged document goes through the normal `configure(…, integrationPatch=true)`, which seals
  secrets (`install.go:1440-1456`) and calls the plugin's `/ether/configure` (`install.go:1468-1474`).
  Any field error from the plugin becomes one generic message (`:447-449`).
- **Secrets stay sealed.** A `kind: secret` field is stored in `row.Secrets` (`install.go:1376-1400`),
  shown to the console only as `Saved` (`:257-262`), and reaches the plugin through
  `/ether/configure` (`install.go:1350-1373`) and `secrets.get` (`host.go:172-191`) as today.
- **Environment variables.** For integration-owned fields and the enable key only (`:149-156`):
  `ETHER_PLUGIN_<ID>_<FIELD>`, upper-cased, `.` → `_DOT_`, `-` → `_DASH_`. For this plugin the IA
  password would be `ETHER_PLUGIN_COMMUNITY_DOT_FIZZWHIRL_DOT_ROMM_DASH_APPS_ARCHIVEORGPASSWORD`. A
  non-secret value is typed by the field's kind into settings (`:158-177`, `:184-190`); a secret is
  served by `secrets.get` (`host.go:175-177`) and `/ether/configure` (`install.go:1370-1373`). Either
  way the field shows as locked (`:253-256`) and redaction covers it (`delivery_secrets.go:27`,
  `store.go:1384`).

### On and off

- There is no separate call: the state is the setting **`integration.<key>.enabled`**, computed on every
  settings read (`runtimeContentSettings`, `:179-212`, used by `host.settings` at `host.go:131-141`
  and by `/ether/configure` at `install.go:1362`). Stored value first; if none, on when
  `defaultEnabled` **or when the integration has required fields** (`:194`); an environment value
  wins (`:196-200`); forced off while any required field is empty (`:201-208`). The plugin must read
  it and stop the work itself.
- Turning one off deletes nothing. **Delete** on its tab turns it off and clears its unlocked fields
  (`:402-410`). A turned-off catalogue stays in any library's `sources`, and the library filter reads
  `sources` without looking at the enable state (`pluginitems/visibility.go:180-201`), so its items
  stay visible unless the plugin unpublishes them; the source picker only stops offering it
  (`catalogue_sources.go:167`).

### Test and status card

- **Test** posts to `testRoute` with **no body** (`:388`), unlike a setup step's test, which gets
  `{step, fields}` (`setup.go:243-251`). A non-200, an error or unparsable JSON is a fail; the
  console gets only `{"ok": bool}` (`:389-396`), shown as "Connection works" or "Connection test
  failed" (`ContentIntegrations.tsx:225-243`). The plugin's message never reaches the owner.
- **Status** is read from the plugin's own KV key `integration.<key>.status` (`:269-285`; the same
  `plugins_kv` table `host.kv` writes, `store.go:899-905`, `host.go:80,95`): JSON ≤ 1 KiB,
  `{count, lastSync, health}`, `health` one of `ok|error|loading`, `lastSync` not in the future. While
  the integration's `job` is running it reads `loading`, or `error` if that job failed (`:286-295`).
  The badge says Off / Importing… / Refreshing… / Needs attention / Ready / On
  (`ContentIntegrations.tsx:22-34`). **The count ("N titles") and "Last synced" are shown only for
  `catalog` entries** (`:141`, `:245-263`).

### `job` and `PrepareLibraryCatalogues`

- `PrepareLibraryCatalogues` (`:305-345`) is called on the **console's** library browse
  (`libraries_console.go:1054-1057`), and nowhere else (one caller; **inferred**: frontend-adapter
  routes such as `/romm/api/roms` never trigger it). It queues the `job` of each enabled catalogue
  integration **that is among the library's `sources`** (`:318-326`), not again while it runs or
  within a minute of finishing (`:328-335`), via `QueueViewJob` (`action_jobs.go:449-466`).
- Since `sources` only ever names a catalogue integration when the kind has `catalogueField`
  (set at `kindcatalog.go:261-273`, selectable only then, `catalogue_sources.go:174`), **a `job` is
  inert without `catalogueField`**.
- Jobs are keyed `pluginID|route` (`action_jobs.go:519-525`), and the scheduler checks the same key
  for `/ether/job/…` calls (`events.go:472-475`). A scheduled call that answers `{job}` starts it
  through the same runner (`events.go:480-488`). So if an integration's `job` were
  `/ether/job/maintain`, browse and the 15-minute schedule would share one run rather than race
  (**inferred** from the keys; untested).

### Library binding (`7097c26fe`)

- **What it means.** A kind that sets `library.catalogueField` gets each of its `catalog`
  integrations as a selectable source `plugin:<id>:<kind>:<key>` (`core/plugin_catalogue_source.go`)
  in the library's **Titles come from** (`catalogue_sources.go:163-185`). A library whose `sources`
  name any of them shows only items whose `catalogueField` holds one of the chosen keys
  (`pluginitems/visibility.go:180-201` → `libraryfilter/plugin.go:13-45`); a parent shows when a
  descendant up to 4 levels down matches. Several catalogues per kind are an OR over the keys.
- **Existing libraries.** On every library upsert, a kind with `catalogueField` whose library has no
  sources, or only the plain kind source, gets every `defaultEnabled` catalogue of the kind
  (`kindcatalog.go:261-273`). **This is already in v0.3.30** (`kindcatalog.go:259-271` at v0.3.30,
  identical logic). An owner's explicit choice is left alone.
- **It reaches the RomM API.** `kinds.visible` (`host_kinds.go:520-549`) answers through
  `FilterVisibleIDs` (`pluginitems/batch.go:187-204`), which applies the same `LibraryPolicy`. And a
  catalogue selection makes that policy **non-passive** (`libraryfilter/filter.go:578-579`), so every
  visibility batch then runs the policy SQL even when the owner has no Rules.
- **Items without the field disappear.** An item whose `catalogueField` does not hold a selected key
  is filtered out. Declaring the field before every item carries it would hide the unrepublished
  ones, in the console and (through `kinds.visible`) on devices.

### Where it appears: "like TMDB"

Settings › Integrations (`web/src/pages/settings/ConnectedServices.tsx`) loads
`catalogueSources?includeDisabled=true` (`:623-626`) and splits plugin entries by role:

- **Catalogues** group (`:1673-1714`): TMDB and TVDB cards first (`metadataCards`, `:1128`), then
  plugin `catalog` integrations, then the plain catalogue plugins (today this plugin's "Retro games"
  card, `:1694-1712`). Declaring **any** `catalog` integration for a kind, `local` included, removes
  that kind's plain card (`catalogue_sources.go:158-162`), and a `local` one is not listed here
  either (`:168`). **A plugin whose only catalogue is `local` vanishes from this group.**
- **Metadata** group (`:1792-1824`): poster providers, OMDb/MDBList, then plugin `enrichment` cards.
- Each card has a switch, a status badge and Set up / Manage (`ContentIntegrations.tsx:130-161`); a
  configured one gets its own tab with Test, its fields, Save and Delete (`:189-314`). TMDB/TVDB use
  the same card component (`IntegrationAppCard`), so plugin entries sit beside them and look alike.
- A disabled plugin that declares integrations is left out of this list altogether, even with
  `includeDisabled` (`catalogue_sources.go:113-114`), so it can be turned back on only from Plugins.

### Versions

| | v0.3.30 | v0.3.31–v0.3.32 | v0.3.33 |
| --- | --- | --- | --- |
| Declaration, validation, settings, env vars, status, test | yes | unchanged (`content_integrations.go` identical 30→32) | fields sorted into manifest order (+4 lines) |
| Default catalogues for existing libraries | yes (`kindcatalog.go:259-271`) | unchanged | unchanged |
| `kindcatalog.go` 30→32 | | +19: host kinds and `HasRatedItems`, not integrations | |
| `catalogue_sources.go` 30→32 | | +6 −1: Arr "loading" health, not integrations | |
| Drawer renders a plugin field | raw (`ContentIntegrations.tsx:45-52` at v0.3.32) | raw | through `toFieldDef`, as the Plugins page does (+25 lines) |

The visibility filter (`visibility.go`, `libraryfilter/plugin.go`) and `host.go` are byte-identical
v0.3.30 → v0.3.33. Of the ~888 commits from the pin to v0.3.33, those touching this feature are
`cac1bbfec`, `7097c26fe`, `73bfdb71a` (console subtabs), `8354f1dc8` (shared enrichment, incomplete
first setup), `b3375d451`, `b58852115` and the v0.3.33 field rendering. The others the pin move must
re-read anyway (`c4d8fc2b9` import progress, `a02588619` global-search opt-out, the plugin runtime and
owner-folder changes); that is the pin move's own work, not this decision's.

## The design for this plugin

### Which parts could be integrations

| Part | Role? | Verdict |
| --- | --- | --- |
| DAT catalogue (MAME lists, Hasheous dumps, libretro DATs) | `catalog` | **No.** One catalogue, one library: nothing to choose. See "The catalogue, considered" |
| LaunchBox Games Database (descriptions, ratings, genres, LaunchBox media) | `enrichment` | **Yes.** Keyless, `defaultEnabled`; switch gates the `build-metadata` LaunchBox pass |
| OpenVGDB (genre, language, release data) | `enrichment` | **Yes**, same shape |
| libretro box art | `enrichment` | **Yes**, same shape; off means no cover URLs |
| Hasheous | — | **No.** It is the DAT source for 34 platforms (`docs/sources.md`); off would drop games |
| Internet Archive account | neither | **Not now.** See below |
| Internet Archive, r-Roms, NoPayStation, Minerva, indexers | neither | **No.** They resolve copies; they neither list titles nor describe them |

**The existing source toggles do not map onto integration enables.** `sourceArchiveOrg`,
`sourceRRoms`, `sourceNoPayStation`, `sourceMinerva` and the indexer settings govern where a copy
comes from (`hosted/src/settings.ts:45-48`); as `enrichment` cards they would sit under *Metadata*
and mislead. They stay where they are.

**The Internet Archive account, considered.** It could be an `enrichment` entry with
`requiredFields: ["archiveOrgUsername", "archiveOrgPassword"]` and `testRoute:
"/ether/v1/setup/archive-account"`. It would gain environment-variable configuration and a card. It
would lose: the setup step (whose fields could no longer be saved, see above, so the step goes); the
step's explanation ("wrong password", "no account for that email"), since the Test button carries a
verdict only; and an honest place, since it would be listed under *Metadata*. An existing install
with an account saved would show it on (`:194`). The trade is poor; an upstream issue asking for an
account/source role is the better route.

### The catalogue, considered

Three shapes were weighed; none earns its cost now.

1. **`local: true` catalogue with `catalogueField`.** The plugin's "Retro games" card disappears from
   Integrations (`catalogue_sources.go:158-162,168`), the library starts filtered to the one
   catalogue, and every item must carry the field. Ether's own example of `local` is a granted
   folder (`docs/plugin-kinds.md:2269-2271`); a 110,000-game DAT catalogue built from the network is
   not that. **Does not fit.**
2. **Non-local, `defaultEnabled` catalogue with `catalogueField` and `job: "/ether/job/maintain"`.**
   A named card under *Catalogues* with "N titles", "Last synced" and Importing…/Ready, and a browse
   that starts maintenance. Costs:
   - **Every item rewritten.** A new `catalogue` field joins `ITEM_SHAPE`
     (`hosted/src/intake/items.ts:125`), so the publish phase rewrites all ~110,000 items, platform by
     platform, through the ordinary republish (`intake/publish.ts:324`,
     `intake/platform-state.ts:49`). Until a platform is republished, a library initialised to the
     catalogue (`kindcatalog.go:261-273`) hides its games, on the console and on devices through
     `kinds.visible`. Order matters: publish the field first, declare `catalogueField` a release
     later, or accept a window in which games vanish. Grout's identifier purge reads a vanished game
     as one to delete from the device (`hosted/src/visibility.ts`, header).
   - **Every platform's `updated_at` moves** (ADR-0074), so Argosy's changes pass re-reads the whole
     library once.
   - **A non-passive policy on every visibility batch** (see "Filter cost" below).
   - **The switch has no safe meaning.** Off for the plugin's only catalogue would have to mean
     "stop maintenance" (items stay, `visibility.go:180-201`) or "unpublish everything" (devices
     purge). Neither belongs on a one-click switch.
3. **Non-local catalogue without `catalogueField`.** Allowed, and it gives the named card with a count.
   But the `job` never fires (no library ever names the source), the plain card is replaced, and the
   switch has the same problem. A small cosmetic gain.

If the plugin ever offers **several** catalogues (say No-Intro, Redump, TOSEC, MAME lists as separate
choices), option 2 becomes worth its cost. An indexed field and a library Rule already do the same
job today, without integrations.

### Filter cost (an estimate, not a measurement)

The filter (`libraryfilter/plugin.go:23-38`) is, per candidate item, a recursive CTE seeded with the
item, a probe for children on `plugin_items_parent_level (library_id, parent_ref, …)`
(`parent_tally.go:606`; games have no children, so it finds none), a join back on the
`plugin_items` primary key, and an `EXISTS` on `plugin_item_fields`'s primary key
`(item_ref, field, v_text, v_int)` (`pluginitems.go:300`). Roughly four index probes an item. A
`kinds.visible` batch of 500 ids adds about 2,000 probes, and a full pass (about 220 batches at
110,000 games) about 440,000: on SQLite with a warm cache, plausibly a few hundred milliseconds a pass
on top of today's 2.2 s (ADR-0025's measurement, `hosted/src/visibility.ts:33-41`). With no Rules
today the policy is passive and those batches skip the policy SQL entirely
(`pluginitems/batch.go:199-204`). **Unmeasured**; it would need timing on the test instance after the
rebuild.

### Draft manifest (the recommended part)

```json
"integrations": [
  {
    "key": "launchbox",
    "role": "enrichment",
    "label": "LaunchBox Games Database",
    "description": "Descriptions, genres, ratings and release dates for each game, matched by title.",
    "logo": "integrations/launchbox.svg",
    "mediaKinds": ["platform"],
    "defaultEnabled": true,
    "testRoute": "/ether/v1/setup/launchbox"
  },
  {
    "key": "openvgdb",
    "role": "enrichment",
    "label": "OpenVGDB",
    "description": "Genre, language and release details, matched by the file's checksum.",
    "logo": "integrations/openvgdb.svg",
    "mediaKinds": ["platform"],
    "defaultEnabled": true
  },
  {
    "key": "libretro-art",
    "role": "enrichment",
    "label": "libretro box art",
    "description": "Box art, title screens and in-game shots from the libretro thumbnail sets.",
    "logo": "integrations/libretro.svg",
    "mediaKinds": ["platform"],
    "defaultEnabled": true
  }
]
```

No `requiredFields`, so nothing leaves `settings.schema.json` and no group is emptied. Logos are
optional; without one the card falls back to the kind's icon (`catalogue_sources.go:176-178`). Check
the brands' logo licences before shipping any. The `launchbox` test would answer
`{ok: true}` when the stored database is current and reachable; a test is optional for the others.

For reference only, the IA account entry that is **not** recommended:

```json
{
  "key": "archive-account",
  "role": "enrichment",
  "label": "Internet Archive account",
  "description": "Optional: reaches files the Internet Archive keeps for members.",
  "mediaKinds": ["platform"],
  "requiredFields": ["archiveOrgUsername", "archiveOrgPassword"],
  "testRoute": "/ether/v1/setup/archive-account"
}
```

Were it adopted: move both fields out of the `archive-account` group into a group that keeps other
fields (or accept an empty tab), drop the `account` setup step's `fields`, and keep
`permissions.secrets: ["archiveOrgPassword"]`.

### What else changes (recommended part)

- **Plugin code.** Read `integration.<key>.enabled` from settings (`hosted/src/settings.ts`) and gate:
  the LaunchBox download and pass in `build-metadata` and the description lookups; the OpenVGDB
  shards; cover-URL building in publish (`ART_SOURCE` would fold in the switch, so a change
  republishes covers). Write `integration.<key>.status` (≤ 1 KiB) at the end of each service's pass:
  `count` of games matched, `lastSync`, `health`. `/ether/configure` must accept the
  `integration.*.enabled` keys (**untested** whether `settingsErrors` ignores unknown keys).
- **Turning one off.** Decide whether existing descriptions and art stay until the next republish or
  are cleared at once. With no backward compatibility, clearing through the shape/fingerprint path is
  the simple rule.
- **KV.** Three new keys `integration.<key>.status`, each with a line in
  `hosted/scripts/kv-doc-baseline.txt`.
- **settings.schema.json.** Unchanged.
- **Setup steps and maintenance.** Unchanged: the 15-minute schedule stays the engine; no `job` on
  enrichment (it is refused there anyway, `:73-78`).
- **Docs.** `docs/operating.md` Settings (the switches live under Settings › Integrations ›
  Metadata), `docs/sources.md`, `docs/upstream/contract.md` (a section for integrations at the new
  pin), an ADR, `docs/status.md`.

## Benefits

- **Consistency with Ether.** Metadata services appear where owners look for TMDB, TVDB and OMDb,
  with the same cards and switches.
- **Per-service switches and status.** An owner can skip LaunchBox's ~110 MB download and 520 MB pass,
  and see per service whether it is Ready, Refreshing or Needs attention, without opening the plugin's
  page.
- **Test buttons** per service, where a test makes sense.
- **Environment configuration** of the enable keys (`ETHER_PLUGIN_…_INTEGRATION_DOT_LAUNCHBOX_DOT_ENABLED`),
  for owners who configure Ether by environment. (The bigger env-var win, the IA password, waits on a
  better role.)
- **Low risk.** No item rewrite, no library change, no filter, no settings moved.

## Downsides and risks

- **Needs a pin move** off `d4e67b45d` (which predates the feature) to v0.3.30 or later, ideally
  v0.3.33. Not a floor raise. The move is ~888 commits of contract re-reading, which should happen for
  its own reasons, not for this.
- **The feature is five days old** (2026-12-03/04) and already changed twice in the UI (v0.3.33 field
  rendering, `8354f1dc8`). Its shape may move again.
- **Verdict-only tests** lose the plugin's explanations; keep detailed text on the plugin's own page.
- **New behaviour for existing installs**: three switches default on (no change), and a switch turned
  off changes what is published.
- **A disabled plugin with integrations leaves the Integrations page** (`catalogue_sources.go:113-114`).
- **For the catalogue route (not recommended):** a 110,000-item rewrite, a full Argosy re-sync, a
  window where games are hidden or purged from devices, a non-passive visibility policy on every RomM
  listing, and an on/off switch with no safe meaning. 1G1R and Rules do not conflict with it (the
  catalogue filter is ANDed with Rules, `libraryfilter/plugin.go:37`, and 1G1R decides what is
  published before Ether filters), and the 15-minute schedule would share the job key rather than race.

## Effort

| Work | Estimate |
| --- | --- |
| Pin move to v0.3.33 (contract re-read, ADR, gate, install, live checks) | separate; several days |
| Three enrichment entries, switches gating the passes, status keys, tests, docs | 1–1.5 days |
| Live check on the test instance (cards, switches, status, env lock, configure) | half a day |
| (Not recommended) IA account as an integration: regroup settings, new test route, drop step fields, docs | half a day |
| (Not recommended) Catalogue with `catalogueField`: field, staged release, republish, Argosy/Grout checks, filter timing | 3–4 days plus a full republish |

## Open questions

Need a live test (after the rebuild, on a pin ≥ v0.3.30):

1. Do the enrichment cards render and save as read here, and does `/ether/configure` accept the
   `integration.*.enabled` keys without a field error?
2. How do the fields render on v0.3.30–v0.3.32 versus v0.3.33 (raw versus `toFieldDef`)?
3. What does a settings group whose fields were all pruned look like in the drawer: an empty tab, or
   hidden? (Matters only for the IA option.)
4. If `catalogueField` is ever adopted: the time a `kinds.visible` pass takes with a catalogue
   selected, on ~110,000 games, against the 2.2 s measured with a passive policy; and the console's
   browse and count with the filter.
5. Does `PrepareLibraryCatalogues` ever run for an `adapterOnly` library, i.e. does the console browse
   it at all? (One caller, `libraries_console.go:1056`; inferred no for device traffic.)

Need an upstream issue (none filed yet):

6. A role for **accounts and sources** (an Internet Archive login, a debrid-backed archive) that sits
   under neither *Catalogues* nor *Metadata*, so credentials gain env-var configuration and a card.
7. Let a test route return a short, redacted message, or a fixed set of reasons, instead of a bare
   verdict.
8. Let the setup wizard save integration-owned fields, or reject at install a setup step that lists
   them (today the values are silently dropped, `install.go:1431-1436`).
9. Keep a plugin with integrations on the Integrations page while it is disabled.

## Rechecked at v0.4.1-beta.4 (`460655c6b`, 2026-12-14)

Ether now has a `source` integration role (`2d745f64a`, in the pin), listed under Integrations →
Library sources beside Radarr and Sonarr. The setup step can still save an integration's fields
(`install.go`), and a card's Test still answers only `{ok}`. The Indexers page lists only
`stream_source` plugins, one row per plugin, in film and TV search. **The owner kept the current
setup** (2026-12-14): Library sources holds services that choose what to add, not where files come
from, and the Internet Archive is both a search and a download, so one switch, its login and Ether's
search order would not map cleanly onto either page. An upstream request for plugin release sources
on the Indexers page (whole-source switch, a login, no order) was discussed and not filed.
