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

## Checks on your own pull requests

A pull request the Owner opens spends no Actions minutes: ci.yml's and compat.yml's jobs skip it, and
the same checks run on the Owner's Mac instead. Before pushing, run

```bash
scripts/local-ci.sh <branch>
```

which checks the branch's exact commit in a clean worktree (actionlint, the manifest, `npm run check`,
the package through Ether's conformance kit, and Grout, Argosy and the RomM shape diff when the RomM API
changes; Argosy needs a JDK 17 and Gradle, the diff needs Docker). After pushing, report what passed:

```bash
scripts/local-ci.sh --report <branch>
```

That posts a `gate` commit status, which main's branch protection requires. Bot pull requests, pushes
to main, the daily runs and releases still run on GitHub.

## Upstream drift

The plugin reads pages and APIs it does not control. When Minerva began lower-casing `data-name`, no
file name the plugin asked for matched any more, and every Minerva play failed with nothing to show
why. `scripts/upstream-drift.sh` checks, once a day on the Owner's Mac, that what the code assumes
still holds:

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
  of its routes, request parameters and response fields that changed since the pin. For a newer
  RomM, when Docker is running, `compat/parity.ts` is run against it too. Adopting a release is
  compat.yml's pull request, or the same edit by hand.

```bash
scripts/upstream-drift.sh                  # check origin/main's code; open, update or close the issue
scripts/upstream-drift.sh --dry-run        # print the issue instead
scripts/upstream-drift.sh --only releases  # one part (minerva, rroms, releases); files no issue
scripts/upstream-drift.sh --install-daily  # a LaunchAgent that runs it daily at 06:30
```

Drift exits 1 and opens one issue labelled `upstream-drift` (a comment on the open one when the
report changed); a clean run closes it. The issue names each field that differs, what the saved page
says and what the live one says. When the live page is right and the plugin must change, fix the
parser, save the page again over its fixture (trimmed to a few rows, as the others are) and update
the shapes the test pins. The run's log is `.git/upstream-drift.log` in the main checkout.

It was written while GitHub Actions ran nothing for this project, so it runs here rather than as a
scheduled workflow. It needs no secret beyond `gh`'s own sign-in, so it can move to one as it is.

## Building the catalogue on your Mac

`catalogue.yml` builds the catalogue on GitHub. `scripts/build-catalogue-local.sh` runs the same build here, from a clean worktree of the
commit checked out:

```bash
scripts/build-catalogue-local.sh                 # every platform, into the test instance's copy
scripts/build-catalogue-local.sh gba nes         # only these; the rest kept from the release
scripts/build-catalogue-local.sh --publish       # then replace the GitHub release's files, as CI does
scripts/build-catalogue-local.sh --publish --accept-drop ps3:NoPayStation   # a drop that was meant
```

Two checks guard `--publish`. The upstream drift check runs first, on the commit being built: drift in
Minerva's pages or the r-Roms megathread, which the catalogue and its sources are read from, stops the
publish before anything is built (`--ignore-drift` overrides it), while a newer RomM, Argosy or Grout
release is only reported. After the build, the regression guard (`hosted/scripts/catalogue-guard.ts`)
compares it with the release it replaces, platform by platform: games, games with a copy the catalogue
names, the Software Library and Minerva page SHA-1 copies, NoPayStation's packages, TDC, each DAT
group's records, metadata, and the last build's files and regions that carried over. A count that falls
by more than 5% (and more than 5), or by more than 50 whatever its share, or a carried-over count by more
than 1%, or a count of games or of badly formed names that rises too far (`isRise`), **holds that platform at its last build**, and the rest are published
([ADR-0116](docs/adr/0116-a-platform-that-got-worse-is-held.md)). A build of a new import format has
nothing to hold a platform at, so there it stops the publish;
`--accept-drop <slug>` accepts a platform's drops, `--accept-drop <slug>:<field>` one field's. The slug
is the pinned slug the guard's table shows (`hosted/src/sources/platforms.ts`: `dc`, not `dreamcast`) and
the field one of that platform's columns, spelled as the table spells it; an `--accept-drop` naming no
platform of either build, or no field the guard reports for it, stops the guard (exit 2) with the slugs
or fields close to it, rather than being listed as accepted while it matched nothing. Its table
is printed in the build log and written into the release notes with what was accepted. Without
`--publish` both only report. archive.org's sets and Minerva's listings are matched to games at play
time and no catalogue file records them, so the guard cannot count them: a host changing under them is
the drift check's to catch.

On GitHub the build is weekly and needs the repository secrets `IGDB_CLIENT_ID`, `IGDB_CLIENT_SECRET`,
`RA_API_KEY`, `IA_ACCESS` and `IA_SECRET`: it stops at once naming any that is missing. When a platform moved more
than usual, `catalogue-review.yml` has Claude Code find out why and open a pull request if the fault is ours
([ADR-0117](docs/adr/0117-automated-catalogue-builds-are-checked-looked-at-and-undone.md)). A local build leaves the same
list in `~/.ether-test/catalogue/review/review.md`.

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

It writes to `~/.ether-test/catalogue/releases/download/catalogue-<format>/`, the local copy the test
package reads (`install-test.sh`), so the test instance adopts the build at its next maintenance slice:
test a build there before `--publish` puts it in front of every install. `--publish` builds only a
commit on main. IGDB's fields need the project's Twitch app in `~/.ether-test/keys/igdb.env` (mode
600: `export IGDB_CLIENT_ID=…` and `export IGDB_CLIENT_SECRET=…`); without it the build stops unless
`--no-igdb` is given, which `--publish` refuses. Achievement counts need a RetroAchievements web
API key in `~/.ether-test/keys/retroachievements.env` (mode 600: `export RA_API_KEY=…`); without it
the build leaves them out, and `--publish` refuses.

## Versions and releases

- Bump `version` in `manifest.json` for every change a running install should pick up: Ether replaces
  an installed plugin only when the version is higher. `install-test.sh --bump` does it.
- Add a line under `## [Unreleased]` in [CHANGELOG.md](CHANGELOG.md) for anything a user would notice.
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
