# Agent instructions

The plugin makes Ether answer as a RomM server for two clients, Argosy and Grout. `docs/status.md` is
where the project stands and what to do next, `docs/README.md` indexes the rest. Keep `docs/status.md`
current when something it lists is done, measured or newly open; a change not yet seen on a real
install gets an entry in `docs/unseen-live.md` (long: search it, don't read it through).

## One build

The TypeScript in `hosted/` is the whole product ([ADR-0009](docs/adr/0009-hosted-only.md)). A doc
sentence describing a `providers/*.py` module means the hosted module of the same name; new plugin
behaviour goes in TypeScript, because Ether loads nothing else.

`hosted/dist/plugin.js` is committed and is what Ether loads, so rebuild it with every source change
(`npm run build`): a stale bundle installs and then runs old code.

## Working beside other sessions

Several Claude sessions often have the main checkout open, and one switching branch moves the others'
uncommitted work with it. Make changes in a git worktree of your own, then `npm ci` in its `hosted/`.

## Checking a change

- While working, run the tests for what you changed: `cd hosted && node --test test/<name>.test.ts`.
- Once at the end, the gate: `cd hosted && npm run check` (typecheck, layers, docs, bundle, all tests;
  about 20 seconds). Don't re-run what passed, or benchmark, unless the task is about speed. For a hard
  bug or a stored-format change, check as much as it needs.
- The pre-commit hook runs the gate too, once `git config core.hooksPath .githooks` is set. Keep the
  path relative: an absolute one stops working, without a word, when the checkout moves.
- GitHub runs the checks on every pull request, and main requires its `gate`; merge once it passes.

Before changing a listing or a download, read `docs/client-landscape.md`: Argosy and Grout want
opposite shapes. `CODING_STANDARDS.md` is for review.

## The test instance

The test Ether, its owner token and its database are under `~/.ether-test`, not `/tmp`, which is
cleared (`docs/operating.md`, "The test instance"; `~/.ether-test/bin/romm-ether status`). The scripts
find them without being told.

- `hosted/scripts/install-test.sh [--bump]` runs the gate, then packs and installs.
- `hosted/scripts/db.sh logs|calls` reads that instance's plugin log and calls.

Packages come from `scripts/pack.sh` everywhere, so what is tested is what ships. Releases are cut by
tagging `v<manifest version>` (`CONTRIBUTING.md`, "Versions and releases").

## What an upgrade keeps

Settings, and everything a viewer stored (saves, states, devices, collections, plays, screenshots),
survive every upgrade from 1.0.0; the rest is rebuilt. [ADR-0112](docs/adr/0112-what-an-upgrade-keeps-from-v1.md)
has the rules. In short:

- **Kept** (`hosted/scripts/kept-keys.txt`): adding an optional field is free. Anything else takes a new
  key version, a conversion on read, and an upgrade fixture taken from the version before
  (`hosted/scripts/take-upgrade-fixture.ts`; `hosted/test/upgrade.test.ts` runs every one). Never edit a fixture.
- **Rebuilt** (catalogue, indexes, listings, proofs, caches): bump the version in the key and rebuild; do
  not read both shapes. A key the code stops using is deleted by the code, since nobody clears an install by hand.
- **Ether**: the plugin runs on the pin and later (`minEther`), so when the pin moves, delete what the old
  version needed rather than branching on it.

## Upstream assumptions

Ether is pinned to the commit at the head of `docs/upstream/contract.md`, normally its newest finished
release ([ADR-0087](docs/adr/0087-follow-finished-ether-releases.md)). Every claim about host behaviour
is checked against source at that commit, and the file names it. What is not in the contract as
verified does not exist yet, even if Ether promised it: record a new assumption there first, citing the
issue it waits on. The contract is long; search it for the host call you need.

`.github/ether-release` is the oldest Ether release the plugin supports; CI runs its `ether plugin
check`. A new finished Ether release opens an issue and a draft pull request on `ether/<tag>`, where
Claude Code works through the checklist ([ADR-0086](docs/adr/0086-releases-adopted-by-pull-request.md)).
Automatic pull requests are reviewed and merged by `auto-merge.yml`, and releases asked for by
`release-pr.yml` ([ADR-0127](docs/adr/0127-automatic-pull-requests-merge-themselves.md)).

## Agent skills

### Issue tracker

Issues live in this repository's GitHub Issues; use `gh`. See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`.
See `docs/agents/triage-labels.md`.

### Domain docs

A single-context repo: root `GLOSSARY.md` and `docs/adr/`. See `docs/agents/domain.md`.
