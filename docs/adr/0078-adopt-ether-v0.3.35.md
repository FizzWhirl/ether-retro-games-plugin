# ADR-0078: Adopt Ether v0.3.35, a tagged release

- **Status:** Accepted
- **Date:** 2026-12-11
- **Supersedes:** [ADR-0072](0072-adopt-ether-d4e67b45d.md) as the pin
- **Related:** [ADR-0045](0045-follow-ether-head.md), [ADR-0010](0010-stream-unverified-as-last-resort.md),
  [ADR-0032](0032-stream-what-a-published-digest-proves.md), `docs/upstream/contract.md` ("In the pin
  since `d4e67b45d`"), issues #7 to #10 (Ether v0.3.32 to v0.3.35 released)

## Context

The pin had been `d4e67b45d`, an untagged head of `main` after v0.3.29. Ether has since tagged v0.3.30
to v0.3.35, 1,103 commits; v0.3.35 (`54a8106a7`, 2026-12-09) is the latest and is also the head of
`main`. The v1 checklist asks for the pin to move from a head commit to a tagged release
(`docs/status.md`, "Before declaring v1", item 4).

Every contract entry whose cited file changed between the two commits was read again at v0.3.35: the
plugin host calls, jobs, the hosted runtime, the kind resolver, the frontend adapter, the debrid
service, the blob cache and `kindstream`. One change breaks something the plugin relies on; the rest
are new features the plugin does not use or changes it does not notice. They are listed in the
contract's "In the pin since `d4e67b45d`".

**What breaks: a `range` source's digests are now checked on every read** (`ce3093713`, in v0.3.34).
`openRangeSource` passes a ranged read through `applyDigests`, as it already did a `container` member
or a `release` file. Before, a ranged read checked the size only, and the plugin declared the
catalogue's digests on its `range` sources knowing they would be checked only on a download. Now a
source that declares a digest and has no `maxBytes` is read whole into the library cache and checked
before a byte is served when it fits the library's download limit (2 GiB by default), all inside the
candidate's 30 s open. At archive.org's 1 to 2.6 MB/s anything past about 30 MB would fail every
time. Since the same change, the verifying stream over a larger file keeps its concurrent reads, and
a read past the hashed frontier leaves the check pending rather than giving it up.

## Decision

1. **Pin to v0.3.35** (`54a8106a7`), a tagged release, built from source, and set the supported
   floor (`.github/ether-release`) to it. The manifest schema is re-vendored (`ether.search`,
   `contributes.integrations`, `minEther`, `library.when`, `levels[].presentation`; none used).
2. **Every `range` source that declares digests declares `maxBytes` of 16 MiB** (`streamedRange`,
   `sources/declared.ts`): the published-digest stream (ADR-0032), the provider-verified file, and the
   unverified name match (ADR-0010). A file above it streams at once with its digests checked as the
   bytes pass; one at or below it is read whole and checked first, a few seconds from archive.org. It
   is the threshold a debrid release already uses (`STREAM_VERIFIED_ABOVE`, ADR-0034).
3. **The unverified tier keeps its digests.** ADR-0010's rule is that what could not be checked is
   served and what is checked and wrong is not. Ether now checks it, so a name match that is another
   dump is refused: at or below 16 MiB before anything is served, above it at the read that completes
   the file, which a client sees as a failed download.
4. **No other code changes.** Nothing in the plugin existed only for `d4e67b45d`.

## Consequences

- The test instance runs v0.3.35 (`~/.ether-test/builds/54a8106a7`), its data folder from before the
  swap kept at `~/.ether-test/romm/backups/pre-54a8106a7`.
- A `range` source is now checked by Ether, not only credited to the published digest, so its label
  ("streamed from archive.org") is a statement Ether enforces.
- A 429 or 503 the plugin answers on any route (a lost platform's listing, ADR-0073) turns the plugin's
  health to "error" until its next 2xx, without counting towards auto-disable (since v0.3.30). It
  shows in the drawer and changes no behaviour.
- The plugin now follows tagged releases. Whether v1 keeps following Ether's head between releases
  (ADR-0045) is still open, with the pin move done.
