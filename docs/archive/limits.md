# The grant we ask Ether for, and why it is the size it is

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

The plugin declares `ether.runtime.limits`. Ether computes the grant as
`granted = min(ceiling, request)` — `internal/plugins/runtime_limits.go`,
`grantedRuntimeLimits` — so **a request can only ever lower what an operator allows, never
raise it.** Everything below follows from that one line, and so did two real failures.

The numbers live in one place, `hosted/src/limits.ts`, and a test asserts the manifest matches
it. Two copies is deliberate: the manifest is what the host reads, and the constants are what
the copy and the refusal message quote.

## What is measured, and what is asked

Measured with Python's `zipfile` against the 15 real dumps cached by two live installs, not
read off a wiki.

| Limit | Measured worst case | Asked | Headroom | Ether's default ceiling |
|---|---|---|---|---|
| `fetchBytes` | **173 MiB** — `Commodore Amiga.zip` | 4 GiB | 23× | 8 GiB |
| `archiveMemberBytes` | **496.4 MiB** — LaunchBox `Metadata.xml` | 2 GiB | 4.0× | 8 GiB |
| `archiveExpandedBytes` | **1.52 GiB** — the Amiga dump expanded | 8 GiB | 5.3× | 32 GiB |
| `archiveMembers` | **42,919** — the Amiga dump | 1,000,000 | see below | 65,535 |
| `memoryBytes` | guest heap in use | 384 MiB | — | 2 GiB |
| `deadline` | one owner job | 2h | — | 12h |

The widest dump is also the largest download and the deepest expansion, so one file sets three
of the four rows. Its central directory is **3.24 MiB** across 42,919 members, which matters
because the host's directory cap is `min(64 MiB, members×65536, memory/8)` — 48 MiB for our
grant, so 15× above the worst case.

### A cap is free, a reservation is not

`fetchBytes`, `archiveMemberBytes`, `archiveExpandedBytes` and `archiveMembers` only bound what
the host will hand over. Asking for 8 GiB costs nothing when you use 173 MiB, which is why those
are generous. `memoryBytes` **is** the guest's heap — it is allocated — so it is sized to
measured use rather than to what might one day be needed.

### Why members asks for a million when it will get 65,535

Every other cap is asked for at a value comfortably above what is measured. Members is asked
for at the largest request the host accepts (`ArchiveMembers > 1000000` is refused), for a
reason that the `min()` rule creates:

- Ask **65,535** and the grant is 65,535. An operator who raises the ceiling in the console gets
  no change, because our request is the binding term. The limit appears to be broken.
- Ask **1,000,000** and the grant is `min(ceiling, 1,000,000)`. On a default install that is
  still 65,535 — identical behaviour — but an operator's override now takes effect.

So the Overview page reads *asked for 1,000,000 / allowed 65,535* for **Files per archive** on a
default install. That is not a mismatch to fix: it says the host's ceiling is what binds, and
that the plugin will use whatever the operator grants.

**This is the one cap with no headroom to buy.** A dump with more than 65,535 members cannot be
read on a default install at any request value; only an operator override, up to 1,000,000, can
move it. That is why the refusal message below matters more than the number, and why there is a
build-time guard.

## The guard: a new dump has to be measured before it is pinned

`scripts/probe_dump_members.py` reads the member count of every pinned ZIP dump from its own
end-of-directory record — one 64 KiB range request each, no download — and records the table in
`test/fixtures/dump-members.json`. The test suite then fails if:

- a platform pinned to a ZIP has **no** recorded count, so adding a bulk dump to `pinned.ts`
  cannot happen without measuring it;
- any recorded dump is **over the allowance**;
- the widest dump creeps past **70%** of the allowance, which is where the Amiga dump sits now and
  close enough that the allowance itself needs revisiting rather than the dump.

```
python3 scripts/probe_dump_members.py            # the table
python3 scripts/probe_dump_members.py --write    # refresh the fixture
python3 scripts/probe_dump_members.py --check    # fail if a dump has grown
```

Measured 2026-11-17, all 25 pinned ZIP dumps:

| dump | members | of the 65,535 allowance |
|---|---|---|
| `amiga` | **42,919** | 65% |
| `ps3` | 26,102 | 40% |
| `ps2` | 7,303 | 11% |
| `3ds` | 5,760 | 9% |
| `psp` | 5,836 | 9% |
| `acpc` | 5,156 | 8% |
| everything else | under 4,000 | under 6% |

The Amiga dump is the only one anywhere near the wall, and it was the one that failed. Note the
probe sends a real `User-Agent`: Hasheous answers **403 to `Python-urllib`** and 206 to anything
else, so the default agent reads as a hard failure rather than as a block.


## When it does fail: what used to happen

A clean install of 73 platforms reported:

```
1 platform failed to ingest; the reason is in the plugin log.
```

There is no plugin log an operator can open from the console, and the actual reason was:

```
plugins: ZIP directory exceeds owner limits or has unsupported layout
```

That message names no file, no number and no remedy — and it is *shared*: the same string is
returned for too many members, a directory over the cap, a compression ratio over 1000:1, and a
malformed end-of-directory record. It was the Amiga dump, 42,919 members against a grant of
32,768.

Three things changed:

1. **The caps above.** The member cap was the binding term; 32,768 was our own number, so this
   was a limit we had imposed on ourselves and could not see.
2. **The count is measured.** On a size refusal, the plugin reads the archive's
   end-of-directory record — four bytes, one 64 KiB read of an already-cached blob, failure path
   only — and puts the real number in the sentence.
3. **The catalogue page quotes the reason** instead of pointing at a log, and a refusal that is
   *not* about the count says so, because guessing which term was binding would send an operator
   to raise a limit that was never the problem.

The result, on that same failure:

```
Commodore%20Amiga.zip (173 MiB downloaded): it holds 42,919 files and this install allows
65,535 per archive. This build asks for 1,000,000 and Ether grants the lower of that and its
own ceiling. Raise "Files per archive" under Limits on this plugin page, then build again, or
use a dump that is split into smaller archives.
```

## The two traps in reading this grant

- **`memoryBytes` defaults to 32 MiB** even though the ceiling is 2 GiB
  (`runtimeLimitsWithCeilings` starts at `min(32 MiB, ceiling)`). A plugin that wants a bigger
  heap must ask by number.
- **A spoofed deadline gets the call killed.** `x-ether-deadline` decides the read slice: half
  the remaining budget, capped at 180 s. Sending a two-hour deadline to a route that the adapter
  will cut at 30 s produces a 180 s slice and a `502 adapter unavailable` after exactly 30.176 s.
  Measured. The slice is a function of the budget the call *actually* has, which is why the
  header is trusted only because Ether sets it.

## Where the current numbers are recorded

- `hosted/src/limits.ts` — the values, the ceilings, and `explainArchiveRefusal`.
- `hosted/test/limits.test.ts` — headroom ratios against the measurements above, the manifest
  matching the constants, and the refusal message both ways.
- [Upstream contract](upstream-contract-history.md) §10 — the host side: which checks share that one
  error string, and the grant-scaled directory cap.
