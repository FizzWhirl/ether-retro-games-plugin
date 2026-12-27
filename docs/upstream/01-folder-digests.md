---
labels: enhancement
---

> Filed: [#447](https://github.com/braedonsaunders/ether/issues/447) against v0.3.9.
> **Shipped in v0.3.10** (`16053c6`), extended with uncapped background jobs.
> Verified shape and consequences: [contract #01](contract.md#01--foldershash).

## Problem

A hosted plugin can serve a file it cannot identify.

`FoldersStat` returns `FolderEntry{Name, Path, Dir, Size}` — and by design never contents:

> `FoldersList` and `FoldersStat` need `folders: read` and an owner-picked root. **They never return file contents.** — `internal/plugins/contract.go`

That is the right call for confidentiality. But it also means no host service returns a **digest**, so a plugin can measure a file and not recognise it. Any plugin that must verify content against a trusted manifest — ROM sets (No-Intro, Redump), scene release manifests, package integrity — is pushed out of the hosted runtime entirely. It has to ship a sidecar process and ask the operator to mount a path into it, which trades the folder picker and host-side path confinement for the ability to hash.

## Proposed change

A host service that returns digests and no bytes:

```
folders.hash(root, path) -> { size, modTime, crc32, md5, sha1 }
```

- Requires `folders: read` and an owner-picked root, identical to `folders.stat`.
- Same containment: `os.OpenRoot`, `EvalSymlinks` on root and target, `..` refused, revocation honoured. `folders.hash` should reuse `folderCheck` verbatim.
- Streams through `io.MultiWriter` into three hashers — bounded memory regardless of file size, no `ReadAll`.
- A per-call size ceiling and the existing rate limiter are plenty; hashing is I/O-bound and idempotent.
- Batching is optional: a bounded list of paths per call would halve round trips on a folder walk, but one path per call is enough to ship.

## Why this is narrower than a read grant

A digest is not content. A buggy or hostile plugin holding `folders.hash` can learn that two files are identical and see their sizes; it cannot exfiltrate a file. That is a materially smaller blast radius than a streaming read, which is why this asks for the digest service rather than for `folders: read` to gain a byte-read mode.

## Precedent in this codebase

- `host.folderCheck` already performs the containment and grant check.
- `adapters/streams.go:validateLocalFile` and `openGrantedLocalFile` already resolve symlinks and open through the granted descriptor, refusing revocation.
- `kit/check.go` already models permission-gated host services with `folders.stat`.

So the new work is the hashing loop and a permission sheet line, not a new security model.

## What it unlocks

- A hosted plugin can serve a **verified** local library: no sidecar, no tunnel, no mount as the security boundary, one-click install from the console.
- `ether.file` serving then works for those items, because it is hosted-only — which today reads as a trap for exactly the plugins that need to identify files.

## Fallback if declined

We remain a remote sidecar and ask operators to mount a path, documenting that the mount is the confinement boundary. This is the current design and it works; it is simply worse for the owner than a folder picker.
