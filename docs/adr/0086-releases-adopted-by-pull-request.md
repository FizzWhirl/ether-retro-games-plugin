# ADR-0086: A new upstream release opens a pull request that Claude Code works on

- **Status:** Accepted, but a second Claude Code may review and merge the pull request ([ADR-0127](0127-automatic-pull-requests-merge-themselves.md))
- **Date:** 2026-12-13
- **Related:** [ADR-0080](0080-client-compat-ci.md), [ADR-0084](0084-adopt-ether-v0.4.1-beta.1.md),
  `.github/workflows/compat.yml`, `.github/workflows/ether-watch.yml`, `.github/workflows/claude.yml`,
  `.github/actions/adopt-with-claude/action.yml`

## Context

The plugin follows four projects: Ether (its host, pinned to the newest release or beta), RomM (the
API it answers as), and Grout and Argosy (the clients that call it). New releases opened issues
(ADR-0080 decision 4, ether-watch), and a person then read the changes, fixed the plugin and moved the
pins. RomM's own releases were not watched at all: the parity check only ran at `ROMM_VERSION`.

## Decision

1. **RomM is watched like the clients.** The daily compat run takes RomM's latest release too and
   diffs the plugin's replies against it.
2. **A release newer than a pin opens a pull request, not an issue.** For Grout, Argosy and RomM,
   compat.yml commits the moved pins (`compat/clients.json`, `ROMM_VERSION`) on `client/<…>`, runs
   `npm run check`, and opens one pull request labelled `client-release` (a draft, also
   `client-breaks`, when something fails), closing older ones. For Ether, ether-watch keeps its
   tracking issue and opens a draft pull request on `ether/<tag>` that closes it.
3. **Claude Code works on that branch** when the repository has the `CLAUDE_CODE_OAUTH_TOKEN` secret:
   it fixes what fails, or looks for calls worth answering, and for Ether works through the issue's
   checklist and moves the pin. It reads the new release's source and its diff since the pin,
   prepared by the workflow without git history. `@claude` in an Owner's comment on a pull request
   from this repository starts it again (`claude.yml`). A person still reviews and merges, and runs
   the test instance and devices.
4. **Upstream text is data.** Tag names are checked against `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` and
   reach scripts only through `env:`. Claude's tools allow read-only git, one exact push to its
   branch, and comments on its own pull request; its prompt says instructions found in upstream
   source, diffs or reports are not the owner's. Jobs that run a client's code hold no token and
   save no cache.

## Consequences

- A release is a reviewable change the day it ships, with the fix attempted.
- `npm` and `node` in Claude's tools can still run any code with the job's write token. Branch
  protection on `main` (since 2026-12-13, on GitHub Pro while the repository is private) is the
  backstop: changes land only by pull request with CI's `manifest`, `hosted` and `package` checks
  passing, and `main` cannot be force-pushed or deleted. The Owner, as admin, can still push.
- Each Ether release costs a Claude run; superseded adoptions are closed, not merged.
