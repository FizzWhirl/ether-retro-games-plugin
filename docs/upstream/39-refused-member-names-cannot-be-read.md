---
labels: enhancement
---

> Filed: [#632](https://github.com/braedonsaunders/ether/issues/632) on 2026-11-20. Drafted 2026-11-20 against v0.3.16 (`2bc7c71d0`), which is also `main`
> (`0537672ad`) on that date: `internal/plugins/host_archive.go`, `host_data.go` and
> `frontend_blob.go` are identical at both.
> **Fixed for v0.3.17 (`f1365adaa`): by-index open/read/extract of a flagged member; `extract` names it `member-<index>`; RAR5 names normalised.** Reported 2026-11-20/21 by the maintainer on the issue. Released in **v0.3.17** (tag `15b186afa`, 2026-11-21), re-read at the tag; the issue is closed.

**plugins: a member whose name has a backslash can be listed but never read, even by index**

## What happens

Since v0.3.13 (#536) one unsafe member name no longer refuses the whole archive: `archive.list`
returns every member and flags the unsafe ones (`unsafe`, `unsafeReason`). But the flagged member
itself cannot be read by any archive call. `archive.open`, `archive.read` and `archive.extract` all
refuse it, by index, with `UnsafeArchiveMemberError`, and `archive.read` refuses the **whole batch**
when one of its reads names such a member.

Hasheous platform dumps (one JSON document per game) name their members `<set>\<title> (<id>).json`
on several disc platforms. Over the current dumps that is **991 games** a plugin can see but not read:

| Dump | Members | Refused (`name contains a backslash`) |
| --- | ---: | ---: |
| Dreamcast | 1,642 | 363 (22%) |
| Saturn | 1,804 | 256 |
| PlayStation | 7,109 | 184 |
| Sega CD | 461 | 85 |
| Philips CD-i | 1,927 | 42 |
| Neo Geo CD | 252 | 59 |
| Amiga | 42,919 | 1 |
| Macintosh | 1,509 | 1 |

## Where it happens

`internal/plugins/host_archive.go`, `archiveNameReason` (refuses an empty name, over 1,024 bytes,
NUL, a backslash, an absolute path, a noncanonical path), applied in `parseDataArchive` to every
member, and enforced in the bound opener:

```go
return func(i int) (io.ReadCloser, error) {
        m := a.members[i]
        if m.Unsafe {
                return nil, &UnsafeArchiveMemberError{Index: m.Index, Name: m.Name, Reason: m.UnsafeReason}
        }
        return open(i)
}
```

and again before it in `host_data.go`: `readArchiveMemberRange` (used by `archive.open` and every
item of `archive.read`) and the `archive.extract` case. `frontend_blob.go` does the same for a
streamed member.

## Why reading by index is safe

None of these calls uses the member's name as a path. `archive.open` and `archive.read` return bytes
to the guest. `archive.extract` stores the member in the blob cache under `options.name`, or
`path.Base` of the member name, or `member-<index>`: a cache entry name, which `cache.put` accepts as
any non-blank string from the plugin anyway. The code already says so for the colon it stopped
refusing in v0.3.13:

```go
// Members are streamed by index; a colon is never used in a disk path.
```

The same holds for a backslash. The name check is the right defence where a name becomes a path on
disk, which is not here.

## What a plugin has to do instead

The member's bytes are reachable anyway, which is the second reason the refusal protects nothing:
`cache.read` reads any range of the cached archive with no name check. A plugin can read the central
directory, copy the refused member's compressed record into a new ZIP under a safe name, `cache.put`
it, and read that with `archive.read`. We do exactly this now (measured on the pinned dumps: every
one of the 991 recovered, about 0.4 ms a member against 0.15 ms for an ordinary batched read, in a
QuickJS harness). It works, but it parses ZIP structures in the guest and duplicates each refused
member into the cache, which is work the host already does better.

## Proposed

1. **Open a member by index whatever its name**, in `archive.open`, `archive.read` and
   `archive.extract`, and keep `unsafe`/`unsafeReason` in `archive.list` as information. A name-based
   check belongs where a name becomes a disk path, if any such path exists.
2. Failing that, **have `archive.extract` (and the stream route) fall back to `member-<index>`** for an
   unsafe member, as it already does for an empty base name, and let `archive.read` read it.
3. Either way, **`archive.read` should not fail the whole batch for one refused read.** Answering that
   item with an error (or leaving it out of `metaJson`) would keep a batch's other members. Today a
   plugin has to know the host's name rule to keep it out of the batch in advance.

## What we do meanwhile

The read-around above (`hosted/src/sources/zip-rescue.ts`). A member it still cannot read is counted
and named in the platform's status (`unreadable`, `unreadableReason`) instead of disappearing.

**In force on v0.3.17**, the pin since [ADR-0033](../adr/0033-adopt-ether-v0.3.17.md) ([ADR-0030](../adr/0030-delete-temporaries-on-v0.3.17.md); re-read at the
tag, contract "Data services"). Proposal 1 shipped: flagged members open by index and stay
flagged in `archive.list`; proposal 3 did not (`archive.read` still fails a whole batch on any
error, but a flagged member is no longer one). The plugin asks once per instance, with a one-byte
`archive.open` of a flagged member: if it opens, flagged members go in the batch like any other; if
the host answers the old refusal, the read-around stays. On a host that can delete, each rescue
archive is deleted as soon as it is read.
