# Contributing

Start with [docs/status.md](docs/status.md) (where the project stands and what is next) and
[docs/README.md](docs/README.md) (the index). Decisions are in [docs/adr/](docs/adr/), terms in
[GLOSSARY.md](GLOSSARY.md), and review rules in [CODING_STANDARDS.md](CODING_STANDARDS.md). Before
changing a listing or a download, read [docs/client-landscape.md](docs/client-landscape.md): Argosy
and Grout want opposite shapes.

## Setup

Node 22.18 or later (it runs the TypeScript directly, with type stripping on by default), and Python 3 with `jsonschema` for the manifest
check.

```sh
git config core.hooksPath .githooks   # runs the gate before a commit that touches the plugin
cd hosted
npm ci
npm run check    # the gate: typecheck, layers, docs, bundle is current, tests (offline)
npm run build    # write dist/plugin.js, the file manifest.json points Ether at
npm run dev      # the routes over HTTP on an in-memory fixture
```

`hosted/dist/plugin.js` is committed. Ether loads it as built and bundles nothing itself, so a stale
bundle installs and runs old code: `npm run check` fails on one. Rebuild and commit it with every
source change.

## Repository layout

| Path | What it is |
| --- | --- |
| `hosted/` | **The whole plugin** ([ADR-0009](docs/adr/0009-hosted-only.md)): TypeScript run by Ether's hosted runtime ([hosted/README.md](hosted/README.md)) |
| `manifest.json` | The plugin manifest: runtime and entry, limits, schedule, the RomM adapter, every host contacted. Hand-maintained; its `version` is the plugin's only version number |
| `settings.schema.json` | The settings page |
| `dat-sources.json` | The pinned DAT sources; `hosted/scripts/emit_pinned.py` generates `hosted/src/sources/pinned.ts` from it, and a test fails if they drift |
| `schemas/plugin-manifest.v1.json` | Ether's manifest schema, vendored unmodified from the pinned commit |
| `scripts/check_manifest.py` | Validates the manifest against that schema, then the cross-field rules a schema cannot express |
| `scripts/pack.sh` | Builds the `.etherpkg` from exactly the files Ether reads. CI, releases and the test install all use it |
| `scripts/ether-check.sh` | Runs a released Ether's own conformance kit (`ether plugin check`) on a package |
| `scripts/fetch_bios_manifest.py` | Refreshes RomM's BIOS manifest (`--check` reports drift) |
| `scripts/validate_client.py`, `tools/grout-validation/` | Drive a running adapter as a client would |
| `docs/` | Reference, decisions, upstream requests, audits and the archive |

## Testing on a real Ether

The test instance and its owner token live under `~/.ether-test`
([docs/operating.md](docs/operating.md#the-test-instance)). `hosted/scripts/install-test.sh --bump`
runs the gate, bumps the patch version, packs and installs; it installs nothing if the gate fails.
`hosted/scripts/db.sh logs|calls` reads that instance's plugin log and calls.

## The Ether pin

The plugin follows Ether's finished releases ([ADR-0087](docs/adr/0087-follow-finished-ether-releases.md)). Every claim about
Ether's behaviour is checked against its source at the commit recorded in
[docs/upstream/contract.md](docs/upstream/contract.md); a behaviour not recorded there is not relied
on. `.github/ether-release` is the oldest Ether **release** the plugin supports: CI and releases run
that release's conformance kit.

The **ether-watch** workflow runs daily. When Ether publishes a release, it runs that release's
conformance kit and manifest schema against the plugin and opens an issue labelled `ether-release`
with the results and a checklist for adopting it. If the new release rejects the plugin, the issue is
also labelled `ether-breaks` and the run fails. It also opens a draft pull request on `ether/<tag>`
that closes the issue, where Claude Code works through the checklist when the repository has the
`CLAUDE_CODE_OAUTH_TOKEN` secret ([ADR-0086](docs/adr/0086-releases-adopted-by-pull-request.md)). It can
be run by hand for any tag (Actions → ether-watch → Run workflow).

The **compat** workflow does the same for Grout, Argosy and RomM: releases newer than the pins open
one `client-release` pull request moving them. `@claude` in the Owner's comment on a pull request
starts Claude Code on its branch (`claude.yml`).

## Code scanning

The **codeql** workflow (JavaScript/TypeScript, Python, Actions) runs on every push, pull request and
weekly. In a private copy it skips itself, since code scanning there needs GitHub Advanced Security.

## Checks on a pull request

GitHub runs ci.yml on every pull request, and compat.yml when it touches what the clients read. main's branch
protection requires ci.yml's `gate`. ci.yml runs the tests in three shares of about the same
length, by the times in `hosted/test/times.json`: `node scripts/run-tests.ts --times` takes them again. A test
of code that waits uses `hosted/test/clock.ts`, so that nothing really waits.

**Automatic pull requests merge themselves** while the repository variable `AUTO_MERGE` is `on`
([ADR-0127](docs/adr/0127-automatic-pull-requests-merge-themselves.md)). Every 15 minutes `auto-merge.yml` looks for one and has a second Claude Code read it, and
mend it, then merges it, or assigns it to the owner with a question and the label `ready-for-human`. Take that label off to have it
read again after a new commit. To stop it, or, once stopped, to see what it would do:

```bash
gh variable set AUTO_MERGE --body off
gh workflow run auto-merge.yml
```

## Upstream drift

The plugin reads pages and APIs it does not control. When Minerva began lower-casing `data-name`, no
file name the plugin asked for matched any more, and every Minerva play failed with nothing to show
why. `hosted/scripts/upstream-drift.ts` checks that what the code assumes still holds:

- **Minerva**: a No-Intro and a Redump listing, an `Internet Archive/<uploader>/<item>/` mirror, a
  `/rom?id=` page and its `&format=json`, read with the plugin's own parsers (`providers/minerva.ts`,
  `sources/minerva-page.ts`). For each it compares the fields the code depends on (entries parse,
  names keep their case, sizes parse, the magnet, the torrent, the SHA-1, the `so=` selector) with
  the same page saved in `hosted/test/fixtures/` (`upstream/` and `minerva-wiiu-wua-listing.html`),
  whose shapes `hosted/test/upstream-drift.test.ts` pins. It also checks that a set path without its
  `/` is still a redirect, and that the set's `.torrent` lists the page's file at its size.
- **r-Roms**: every page the indexer reads is still read, and still yields archive.org and Minerva
  sets in numbers near the ones measured, including the Minerva sets above.
- **RomM, Argosy and Grout**: the newest release against the pin (`ROMM_VERSION` in
  `hosted/src/romm/routes.ts`, `compat/clients.json`). A newer one is drift, reported with the lines
  of its routes, request parameters and response fields that changed since the pin. compat.yml
  drives the newest releases every day and opens the pull request that adopts them.

```bash
node hosted/scripts/upstream-drift.ts                        # all of it, printed; exits 1 on drift
node hosted/scripts/upstream-drift.ts --only minerva         # one part: minerva, rroms or releases
```

`upstream-drift.yml` runs the r-Roms part every day. A page that cannot be read fails the run and is no
difference. What differs must still differ ten minutes later; then one
issue a source, "Upstream drift: r-Roms changed", says so and is kept current, and the next clean run closes it. The first time a difference is seen, Claude
Code looks into it and opens a pull request, or comments on the issue
([ADR-0123](docs/adr/0123-claude-code-looks-at-drift-once.md)). To have it look again:
`gh workflow run upstream-drift.yml -f look=true`.

**The Minerva part runs on a home connection**: Minerva answers GitHub's machines 403 (seen 2026-12-27).
A daily job there runs `--only minerva` and starts the same workflow with what it printed, which then
opens the issue, has Claude Code look, or fails when Minerva could not be read:

```bash
node hosted/scripts/upstream-drift.ts --only minerva > report.md
gh workflow run upstream-drift.yml -f minerva_report="$(cat report.md)"
```

Claude Code fetches nothing from Minerva. For a page that differs the report lists its tags, without its
text, which is enough to mend a parser; the next daily report shows whether the fix holds.

The report names each field that differs, what the saved
page says and what the live one says. When the live page is right and the plugin must change, fix the
parser, save the page again over its fixture (trimmed to a few rows, as the others are) and update
the shapes the test pins.

## Building the catalogue

`catalogue.yml` builds the catalogue on GitHub, weekly and when the code that builds it changes on main, and
publishes it to every install. By hand:

```bash
gh workflow run catalogue.yml                                       # every platform
gh workflow run catalogue.yml -f platforms="gba nes"                # only these; the rest kept from the release
gh workflow run catalogue.yml -f accept_drop=ps3:NoPayStation       # a drop that was meant
```

After the build, a regression guard (`hosted/scripts/catalogue-guard.ts`)
compares it with the release it replaces, platform by platform: games, games with a copy the catalogue
names, the Software Library and Minerva page SHA-1 copies, NoPayStation's packages, TDC, each DAT
group's records, metadata, and the last build's files and regions that carried over. A count that falls
by more than 5% (and more than 5), or by more than 50 whatever its share, or a carried-over count by more
than 1%, or a count of games or of badly formed names that rises too far (`isRise`), **holds that platform at its last build**, and the rest are published
([ADR-0116](docs/adr/0116-a-platform-that-got-worse-is-held.md)). A build of a new import format has
nothing to hold a platform at, so there it stops the publish;
`accept_drop` takes `<slug>` for all of a platform's drops, or `<slug>:<field>` for one field's. The slug
is the pinned slug the guard's table shows (`hosted/src/sources/platforms.ts`: `dc`, not `dreamcast`) and
the field one of that platform's columns, spelled as the table spells it; an `accept_drop` naming no
platform of either build, or no field the guard reports for it, stops the guard (exit 2) with the slugs
or fields close to it, rather than being listed as accepted while it matched nothing. Its table
is printed in the build log and written into the release notes. archive.org's sets and Minerva's listings are matched to games at play
time and no catalogue file records them, so the guard cannot count them: a host changing under them is
the drift check's to catch.

The build needs the repository secrets `IGDB_CLIENT_ID`, `IGDB_CLIENT_SECRET`,
`RA_API_KEY`, `IA_ACCESS` and `IA_SECRET`: it stops at once naming any that is missing. When a platform moved more
than usual, `catalogue-review.yml` has Claude Code find out why and open a pull request if the fault is ours
([ADR-0117](docs/adr/0117-automated-catalogue-builds-are-checked-looked-at-and-undone.md)).

Minerva refuses GitHub's machines, so the build uses the page SHA-1s already in the `minerva-pages` release. When
one of the sets `MINERVA_PAGE_SETS` names has new files, read them from a home connection:

```bash
gh release download minerva-pages -D .tmp/minerva-pages --clobber
(cd hosted && node scripts/minerva-page-scan.ts ../.tmp/minerva-pages 35)
gh release upload minerva-pages .tmp/minerva-pages/minerva-pages.json.gz --clobber
```

**A bad build is put back** from the last seven, which every publish keeps in the `catalogue-builds` release:

```bash
scripts/catalogue-release.sh list
scripts/catalogue-release.sh restore catalogue-44-20261224T064708Z   # one of them
```

or run the `catalogue` workflow with that name as `restore`. The next build replaces it, so fix the cause first.

**A held platform** is stale but right. Find out why before letting it go: build it alone
(`node scripts/build-catalogue.ts <dir> <slug>` with `PREVIOUS` set), then compare the names of a few
files with the last build's, and with the source's own dump. If the source now names files another way,
teach the import to read both and the next build passes by itself. If the source corrected itself, accept
the drop. It is compared again at every build, so one the source puts right needs nothing.

**The clone lists move by themselves** ([ADR-0124](docs/adr/0124-the-catalogue-names-the-clone-lists-commit.md)): every four
weeks the build tries retool's newest commit, and names it in the catalogue when the checks pass. When it refuses one, the
issue "Catalogue: newer clone lists not taken" gives the reasons. If it could not check them, the next build tries
again. If a list is missing or damaged, retool renamed or broke it: follow a new name in `sources/clonelists.ts`. If the
lists changed too much but are right, run the `catalogue` workflow with
`accept_drop` set to `clone-lists`; if they are wrong, leave it.

## Versions and releases

- Bump `version` in `manifest.json` for every change a running install should pick up: Ether replaces
  an installed plugin only when the version is higher. `install-test.sh --bump` does it.
- Add a line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) for anything a user would notice,
  each entry on one line: GitHub shows a line break in release notes as one.
- **Releases are pull requests** ([ADR-0127](docs/adr/0127-automatic-pull-requests-merge-themselves.md)). At most once a week,
  `release-pr.yml` opens "Release <version>" from the Unreleased notes; merging it tags the version and publishes it. For one
  sooner, run the workflow with `now` set. A version bumped on main by hand is tagged too, once CHANGELOG.md has its section.
- An upgrade keeps settings and viewers' records ([ADR-0112](docs/adr/0112-what-an-upgrade-keeps-from-v1.md)).
  Before a release: install the last published version, upload a save and a state, upgrade over it, and
  download both. A new settings key or kept record gets a line in `hosted/scripts/kept-keys.txt`.
- Before changing how a kept record or setting is stored, take the last release's upgrade fixture, unless it
  has one: check out its tag and run `node hosted/scripts/take-upgrade-fixture.ts`. `hosted/test/upgrade.test.ts`
  then puts every fixture under the new code and compares what a device sees.
- To release: move the Unreleased notes under `## [<version>] - <date>`, commit, then tag and push:

  ```sh
  git tag v<version> && git push origin v<version>
  ```

  The Marketplace version and the source plugin ship with it, in a release of their own
  ([ADR-0128](docs/adr/0128-a-marketplace-version-and-a-source-plugin.md)); the Marketplace version's own number is 0.x for 1.x.
  The release workflow checks the tag equals the manifest version, runs the gate and the conformance
  kit, packs, attests build provenance, and publishes the package and its SHA-256. Versions below
  1.0.0 are marked as pre-releases.

## Pull requests

- `cd hosted && npm run check` passes, and the bundle is rebuilt.
- Docs that describe what changed are updated in the same commit (`docs/status.md` especially).
- A change to a setting or to what viewers stored keeps what installs hold (`AGENTS.md`, "What an upgrade keeps").
- Commit messages say what changed and why, in plain language.

## Issues

Issues are triaged with `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human` and `wontfix`
([docs/agents/triage-labels.md](docs/agents/triage-labels.md)).
