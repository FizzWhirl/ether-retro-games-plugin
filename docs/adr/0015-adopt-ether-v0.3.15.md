# ADR-0015: Adopt Ether v0.3.15

- **Status:** Accepted; superseded by [ADR-0019](0019-adopt-ether-v0.3.16.md) (the pin)
- **Date:** 2026-11-19
- **Supersedes:** the v0.3.14 pin recorded in [upstream/contract.md](../upstream/contract.md) (which itself
  replaced [ADR-0008](0008-adopt-ether-v0.3.11.md))
- **Related:** [ADR-0010](0010-stream-unverified-as-last-resort.md), [ADR-0014](0014-indexers-and-providers.md),
  [full audit](../audits/2026-11-18-full-audit.md)

## Context

Ether v0.3.15 (tag `ecd2517b8`, released 2026-11-19) contains every change this plugin has asked
for: fourteen issues (#572–576, #579–584, #589–591). Four of them change what the plugin should do,
and the rest need nothing or are unused here. The contract was re-read at the tag before any code
changed.

## Decision

Pin to v0.3.15 as the minimum, and adopt it as follows.

**Maintenance runs as a background job (#589).** The schedule calls `/ether/schedule/maintain`, which
answers `{job: "/ether/job/maintain"}` and returns. The job runs four-minute slices one after another
and ends at the first slice that does no work, so a platform waiting to retry ends the job instead of
spinning it; the next fifteen-minute tick starts a fresh one, and Ether never overlaps them. A first
install now builds continuously, where it built four minutes in every fifteen and stalled every
plugin's health checks while it did. The schedule needs a route of its own because a job's first call
has an empty body, exactly like a scheduled call.

**Multi-file items resolve one part at a time (#576).** Ether reads the `hints.parts` the plugin already
publishes (it accepts `rom` as a part's name), so no item is republished. The resolve route narrows
the item to the requested `partIndex`, and the resolver, the Minerva lookup and the prepare job all
read that one part. A request with no `partIndex` for a multi-part item is still refused rather than
answered with the first part. The RomM content route mints `streamURL(itemRef, partIndex)` for a named
file.

**The set as a whole is still refused to a RomM client.** Grout downloads a multi-file game by its
`fs_name` and unpacks the reply as a ZIP (`download/plan.go`). Ether's whole-item stream joins the
parts end to end, which is not a ZIP, so serving it would be a 200 that the client fails to unpack.
The route answers 501 and names what works: each file by name. Building a stored ZIP from the parts is
possible — the DAT gives every part's CRC and size, which is all a stored ZIP's headers need — and is
a separate design.

**A playback request gets its five seconds (#572).** `budgetFor` no longer falls back to one second;
with no report the deadline is the budget, and a reported unit budget can only make it smaller. The
route table mirrors v0.3.15, including background kind sync on the grant.

**Saves check the store's real headroom (#591).** Before writing, a save asks `kv.usage()` and refuses
with Ether's own figures when the store cannot take it; the 32 MiB save budget stays as the share
saves may claim.

**Every job reply's progress is clamped to 1,024 bytes.** Ether fails a whole job whose progress line is
longer (`runActionJob`). Nothing guarded this before, at v0.3.14 either.

**Nothing to change for** #573 (7z/RAR members stream; the resolver's existing deferral of compressed
members to the prepare job is now cautious rather than necessary), #574 (Minerva's `release.file`
now selects a ROM), #575, #580 and #590 (clearer answers to the client and owner), #581–584 (unused).

## Consequences

- **v0.3.14 is no longer supported.** On it the schedule's `{job}` reply is ignored, so maintenance
  would never run; the manifest `version` moves to 0.44.0 so a running install picks the change up.
- **Multi-file games play in Ether's own console**, and a RomM client that asks for one named file gets
  it. Grout still cannot download a multi-file game, and now says why.
- **Minerva can play ROMs**, still labelled unverified and offered last (ADR-0010).
- **Follow-ups:** a stored-ZIP whole-set download for RomM clients; serving compressed members as
  containers instead of deferring them (#573); and live measurement of first-build time and multi-file
  share on a v0.3.15 install.
