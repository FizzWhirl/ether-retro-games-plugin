> Filed: [536](https://github.com/braedonsaunders/ether/issues/536) against v0.3.12.

---
labels: bug
---

**One member name with a character Windows disallows makes an entire ZIP unreadable**, losing
every other file in it. For a plugin reading platform datasets this costs whole consoles.

## Why

`archive.list` and `archive.open` reject the whole container when any member name fails
`safeArchiveName` (`internal/plugins/host_archive.go`):

```go
func safeArchiveName(name string) bool {
        name = strings.TrimSuffix(name, "/")
        return name != "" && len(name) <= 1024 && !strings.ContainsAny(name, "\\:\x00") &&
                !strings.HasPrefix(name, "/") && path.Clean(name) == name && name != ".." &&
                !strings.HasPrefix(name, "../")
}
```

The refusal is correct as a *path-escape* defence — a member called `..\..\etc\passwd` must never
be unpacked. But the check runs over the whole directory and fails the archive, so a single
`Some Game (Europe: Special Edition).zip` — a colon in a *file name*, not a traversal — makes
every other member unreachable. The guest has no inflater to fall back on, so there is no
workaround from the plugin side.

## Measured

Against Hasheous platform dumps on v0.3.12, reading five of the sets fails outright:

| Platform | Dump | Result |
| --- | --- | --- |
| Nintendo DS | `Nintendo DS.zip` | refused |
| GameCube | `Nintendo GameCube.zip` | refused |
| PlayStation 2 | `PlayStation 2.zip` | refused |
| PSP | `PlayStation Portable.zip` | refused |
| Arduboy | `Arduboy.zip` | refused |

The plugin reports the reason it received, which is how these were found:

> `Ether refuses this archive because one of its member names holds a character it will not
> unpack (a colon, a backslash, a leading "/" or a ".." segment). It rejects the whole ZIP
> rather than the one member, and the guest has no inflater to fall back on, so no file in it
> can be read`

Five of 73 platforms is 7% of the catalogue, and they include three of the largest.

## Suggested fix

Reject the **member**, not the archive. The traversal defence is about what may be extracted;
a listing that names an unsafe member is still useful, and opening a *different* member is
still safe. Either:

1. **List unsafe members but refuse to open them.** `archive.list` returns them with a flag (or
   simply as-is), and `archive.open` on that index returns a clear error. The other members keep
   working. This is the smallest change and the one that recovers the most.
2. **Sanitize at extraction.** Unpack to a generated name instead of the stored one when the
   stored name is unsafe. More work, and it loses the caller's ability to identify the file by
   name — which matters when the name is the only identifier a dataset provides.

Option 1 is preferred: it changes one branch and needs no new API.

## Note on scope

This is not a request to weaken the check. Nothing about `..`, absolute paths or null bytes
should become openable. The archive is currently refused for a reason that is about *one member
file name*, and that reason is doing more work than the security model requires.
