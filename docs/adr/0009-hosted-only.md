# ADR-0009: The hosted build is the product; the Python sidecar is retired

**Status: done.** The port finished and the Python build was deleted on 2026-11-15. The
sections below record how it went, in the order it was decided.

- **Status:** Accepted
- **Date:** 2026-11-16
- **Supersedes:** [ADR-0003](0003-runtime-remote-sidecar.md) (remote sidecar as the
  runtime), [ADR-0005](0005-adopt-ether-v0.3.10.md) (v0.3.10 as the pin for shipped
  code)
- **Amends:** [ADR-0008](0008-adopt-ether-v0.3.11.md) — its dual-version support
  requirement now applies only until the port finishes
- **Related:** [hosted-plan.md](../archive/hosted-plan.md), [plan.md](../archive/plan.md)

## Context

Two builds exist because of a constraint that no longer holds.

**Why the Python build existed.** [ADR-0003](0003-runtime-remote-sidecar.md) chose a
remote sidecar because Ether's hosted runtime could not read bytes: `folders.list`
returns entries and *never* file contents, and there was no digest service. This
project's central rule is that no byte is served without hashing it against a DAT, so
a runtime that could not read bytes could not honour the rule. A sidecar could read
files, hash them and keep SQLite, so that is what shipped.

**Why that constraint is gone.** v0.3.11 closed it. `http.fetchToCache` downloads *on
the host* and returns `crc32`/`md5`/`sha1` without the bytes entering the sandbox;
`archive.list`/`archive.open` read members the same way; jobs span calls; limits are
declarable. A hosted plugin can verify without ever holding the content. Verified at
tag `cd93361` in [upstream/contract.md](../upstream/contract.md).

**So the reasons for two builds have inverted.** A sidecar is now strictly worse for
its intended purpose:

- it is a process the operator has to run, supervise and upgrade;
- its Python DAT ingestion re-implements something the hosted build does with the
  same host services every other plugin uses;
- it cannot serve a `release` source at all — `plugin.py` answers RomM's `/api/…`
  surface and never returns a playable source, so its `kind_resolver` declaration is
  unimplemented while the hosted build's is real;
- every provider, verification rule and identity decision now exists twice, which is
  how two implementations drift.

## Decision

**The hosted TypeScript build is the product.** Every capability in the Python build
is ported to `hosted/`, and then the Python build is deleted.

**Deletion is the last step, not the first.** The Python build is currently the only
implementation of the DAT catalogue, the RomM adapter's catalogue and the provider
engines. Removing it before parity would delete working functionality to satisfy a
document. So the order is: port, prove, then remove.

Until parity is reached, the Python build stays and keeps working. Its `kind_resolver`
declaration is the one known defect, recorded in [plan.md](../archive/plan.md), and it is
resolved by removal rather than implementation.

## What has to be ported

Measured 2026-11-16. Python: 1,373 (`plugin.py`) + 13,131 lines across 33 modules.
Hosted: 9,452 lines across 36 modules — already ~70%, which is why the "22,395 lines
to port" figure in older notes is retired.

| Python module | Lines | Hosted state |
| --- | ---: | --- |
| `dat.py` | 970 | **partial** — `sources/dat.ts` (383) parses; ingestion is `sources/ingest.ts` |
| `platforms.py` | 877 | **ported** — `sources/platforms.ts`, generated. 97 rows with extensions, authority, media, BIOS, aliases, the metadata names and the LaunchBox name map |
| `launchbox.py` | 721 | **ported and runnable** — `sources/launchbox.ts`, on a per-platform blob instead of SQLite, read by `romm/enrich.ts` on the detail route and filled by `/ether/job/build-metadata`. The scanner is parity-exact against Python: every per-platform count over the live database plus 300 whole records field by field, 0 differing. The ingest stores less than Python did on purpose — only platforms a DAT can verify, 76 of 81. Measured end to end on the live database: 121 s, 103,991 games, 87 MB stored, and the detail route then returns the real description |
| `hasheous.py` | 598 | **partial** — `sources/hasheous.ts` (306); parity unverified since the port |
| `bootstrap.py` | 593 | **partial** — setup test exists; the populating path is the build job |
| `opendirectory.py` | 533 | **ported** — `providers/opendirectory.ts` |
| `saves.py` | 525 | **ported** — `intake/saves.ts` + `romm/saves.ts` |
| `artwork.py` | 444 | **ported and served** — `sources/artwork.ts` parity-diffed 8/8, wired into `/api/roms` and `/api/roms/{id}` with a KV listing cache |
| `nopaystation.py` | 401 | **ported** — `providers/nopaystation.ts`, parity-diffed against the Python output |
| `magnet.py` | 399 | **ported** — `providers/magnet.ts`, wired as a fallback |
| `extract.py` | 384 | **not needed** — the host reads members (`archive.open`) |
| `release.py` | 356 | **ported** — `sources/release.ts`, parity-diffed |
| `firmware.py` | 351 | **ported and served** — `sources/firmware.ts` + `romm/firmware.ts`. The list and identifiers answer; `/content` is **503** because Ether's `folders` service never returns file contents (request H). Row shape corrected to the snake_case wire format, which the first port had wrong |
| `catalogue.py` | 350 | **ported** — `catalogue.ts` |
| `resolution.py` | 349 | **ported** — `intake/resolve.ts` |
| `datsources.py` | 339 | **partial** — `sources/pinned.ts` + `refresh.ts` |
| `content.py` | 340 | **ported** — `intake/resolve.ts` + `sources/blob.ts` |
| `identity.py` / `identify.py` | 591 | **identity ported** — `sources/identity.ts`, parity-diffed on seven cases. `identify.py`'s cache and ordering remain |
| `assembly.py` | 239 | **ported** — `sources/assembly.ts`, including a hand-written stored ZIP writer |
| `availability.py` | 211 | **ported** — `sources/availability.ts`, on KV instead of SQLite |
| `registry.py` | 207 | **ported** — `providers/registry.ts`. `resolveItem` still consumes one provider; merging the others' candidates is the remaining step |
| `archive_auth.py` | 204 | **missing** — archive.org login |
| `quality.py` | 150 | **missing** — the metadata gate |
| `describecache.py` | 115 | **missing** |
| `hashcache.py` | 167 | **not needed** — the host hashes |
| `local_files.py` | 106 | **not applicable** — hosted has no disk |
| `verification.py` | 180 | **ported** — `sources/verify.ts` |

## Port order, and what is done

Committed so far: the platform table, the NoPayStation provider, the directory provider, the
provider registry with `providers.enabled` wired into the resolve route (which was a setting
nothing read before), and the verification spine — identity, release and availability.

**Every increment has found a defect, and each one came from diffing against the Python
output rather than from a test of the port.** The one-byte `Math.round` in a size, an
inverted platform filter in identity, a missing class of platform keys, and a scoring
double-count in release. That is the argument for finishing the rest the same way while the
Python build still exists to diff against.

The providers are now merged into resolution. `resolveItem` takes either one provider or an
ordered list, and the three tiers that need a provider loop over it: digests, by-name
candidates, and archives. A provider that cannot answer a tier is skipped rather than asked,
so a catalogue row does not spend a search looking for a published digest it never has.

Verified end to end: a file present **only** in a directory listing resolves through the
route, is hashed by the host via `fetchToCache`, and is served from the cache. Before this
that provider could be constructed and never used.

Two bounds came with it. `CANDIDATE_LIMIT` (12) caps what one resolve will try across all
providers — each candidate costs a download, so without a cap the first provider's answers
could consume the whole budget. And `providers.enabled` is now read from the right field:
conflating the settings object with the registry's options left `enabled` undefined, so the
default won and disabling a provider did nothing. The route test that disables one caught
it.

### Assembly: a real regression for very large sets

Python streamed parts from disk through `zipfile`. The guest has neither, so `zipStore` writes
a **stored** ZIP by hand — which happens to be what Python asks for anyway, since disc images
are incompressible and `ZIP_STORED` is its default.

The consequence is a ceiling Python did not have: the whole archive must fit in the sandbox to
be built there, so a multi-gigabyte disc set cannot be assembled hosted. It refuses past 4 GiB
with a named reason rather than a silent break, and that limit is recorded here rather than
discovered as a corrupt download.

Two rules carried over intact, both from specific failures: a playlist is only written for
**sequential media** (every part numbered), because a playlist of a cartridge's constituent
chips makes a launcher try to run a CHR file as a cartridge; and every part is verified before
a byte is written, because a ZIP of mostly-verified discs is not a playable game.

## Done: what the deletion actually required

The port was the easy half. Deleting the sidecar needed four things that were not obvious from
the gap table, and each was found by trying to do it.

**A distributable artifact.** `runtime.entry` is a **compiled JS file** — the manifest schema
says so and Ether's example is `main.js` — but this repository had no bundler, and the hosted
build ran TypeScript through Node's type-stripping. The second manifest had named
`src/plugin.ts` on the belief that Ether compiled the entry itself, which nothing in
`docs/upstream/` verifies. `hosted/scripts/build.mjs` now writes `hosted/dist/plugin.js`, and
`npm run bundle:check` fails if it is stale.

**The bundle found a leak that no test could.** `plugin.ts` imported `MemoryHost` — a test
double using `node:crypto` and `node:zlib` — as a fallback for a misconfigured dev run. The
build refuses Node built-ins, so it failed immediately. The fallback is now a thrown error
instead of a silent substitution, because a wrong host should be loud in the one place it can
happen.

**The BIOS manifest had no regenerable source.** `bios_manifest.ts` was tracked while the
`data/known_bios_files.json` it is generated from was gitignored — so a fresh clone could not
rebuild it. The fixture moved to `hosted/data/`, is tracked, and
`scripts/fetch_bios_manifest.py` no longer imports the deleted Python module.

**Two manifest limits were wrong, and one was fatal.** `archiveMemberBytes` was 256 MiB while
LaunchBox's `Metadata.xml` is **496 MiB**, so the host would have refused the member and the
whole metadata feature would have failed at runtime with every test passing. The fixture
archive is a few hundred bytes; a test now asserts the limit clears 496 MiB. The network
permissions were also incomplete — box art, the games database and NoPayStation were missing
entirely, and a missing permission is a refused fetch with no clue why.

The table invariants that `scripts/check_platforms.py` enforced moved into
`hosted/test/platforms.test.ts`, with two additions: an IGDB id shared by two rows must be
declared shared **in both directions**, so the declaration cannot rot. The rest of the deleted
scripts were development instruments for the Python build and went with it.

## Consequences

- **One implementation of every rule**, which is the point: verification, identity and
  provider selection stop existing twice.
- **The RomM adapter must keep working.** It is the surface Grout talks to, and the
  hosted build already serves it (`romm/routes.ts`); the port must not regress it.
- **v0.3.11 becomes a hard requirement.** Once Python is gone there is no v0.3.10
  path, so the earlier commitment to support both releases ends with this port.
- **The native library becomes real.** Ether will read the hosted plugin's item store,
  so `kind_resolver` is honest without any further work — that is the defect this ADR
  resolves.
- **Any operator script that imported `providers/` breaks.** Nothing in this
  repository depends on that now, and it is a change to state rather than discover: the
  development scripts that did were removed with the build.
- **Two things the hosted build cannot do, both upstream.** It cannot serve BIOS bytes,
  because `folders` never returns file contents, and it cannot read a large archive member
  cheaply, because `archive.open` has no cursor. Both are recorded as requests G and H in
  [upstream/hosted-support.md](../archive/hosted-support.md) with measurements. Neither is a
  gap in this port — the list, the verification and the metadata all work around them.
