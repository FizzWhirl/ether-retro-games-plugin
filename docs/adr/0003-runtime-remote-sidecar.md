# ADR-0003: Runtime is a remote sidecar

- **Status:** Superseded by [ADR-0009](0009-hosted-only.md). The constraint it
  describes — a hosted runtime that cannot read bytes, so cannot verify — was
  removed by Ether v0.3.11, and the sidecar is being retired.
- **Date:** 2026-11-13
- **Related:** [ADR-0001](0001-adapter-authentication-strategy.md), [ADR-0002](0002-provider-agnosticism.md)

## Context

Ether plugins run in one of two runtimes, chosen by `ether.runtime.kind`:

- **`hosted`** — compiled TypeScript or WASM in a pooled sandbox. Default limits per instance: 32 MiB memory, 30 s deadline, a per-call unit budget, plus hot-path ranking budgets as tight as 2 ms per candidate.
- **`remote`** — a sidecar process the plugin runs itself, reached over HTTP or an outbound WebSocket tunnel. No inbound port needed in tunnel mode, no sandbox memory cap.

Which host services are available differs between them, and one difference decides this design.

### The folder API cannot read bytes

`FoldersList` and `FoldersStat` are documented as returning entries and **never file contents**. From `internal/plugins/contract.go`:

> `FoldersList` and `FoldersStat` need `folders: read` and an owner-picked root. **They never return file contents.**

The `local-folders` example confirms the shape: it lists and stats paths, then returns a stream whose `ether.file` names a **path**, and Ether's own `validateLocalFile` re-checks the path against the grant and serves the bytes itself.

So in the hosted runtime a plugin can learn a file's name, size and mtime, and cannot read the file. Serving is already solved; identification is not.

### Three precise gaps

It is worth naming these exactly, because "the folder API cannot read bytes" is true but reads as though local files are unavailable upstream. They are not:

1. **No digest service.** `FoldersStat` returns `{Name, Path, Dir, Size}`. Nothing returns a hash, so a hosted plugin cannot recognise a file — only measure it. This is the gap that forces a sidecar.
2. **Serving local files is `hosted`-only.** `openGrantedLocalFile` refuses anything whose `RuntimeKind() != "hosted"`, so a sidecar cannot use `ether.file` even with a grant. The two runtimes fail in opposite directions, which is why this felt like a wall rather than a trade.
3. **No `file` playable-source pattern for kind resolvers.** `resolve` accepts `range | download | direct | container | release`. `ether.file` exists only on the stream-source shape — so even with a digest service, a hosted *content kind* could identify a local file and still not play it.

1 and 3 are filed as [upstream requests](../upstream/README.md); 2 is correct as designed and should stay.

### That breaks verification, which is the point of this plugin

Every served item must be verified against a DAT: hash the bytes, compare to a trusted checksum. A runtime that cannot read bytes cannot hash, so it cannot verify. Local-file support under a hosted runtime would mean either:

- serving files on the operator's word, which contradicts the one rule this project does not bend, or
- asking upstream for a new host service (`folders.hash`, or a bounded streaming read).

Neither exists today.

### The rest of the surface is available to sidecars

`kv`, `http.fetch`, `catalog.*`, `viewers.*`, `kinds.upsert/delete/items`, `sources.resolve`, `cache.put/open`, `StreamURL`, `notify`, and `log` are all reachable from a remote plugin over `/ether/plugin-host/*`, authenticated with `X-Ether-Plugin-Credential`. Only folders and `secret.get` are hosted-only; secrets reach a sidecar through `/ether/configure` instead.

## Decision

**The plugin stays `runtime.kind: "remote"`, implemented as a Python sidecar.**

Consequences for local files, whenever they are built:

- They come from a **path the operator mounts into the sidecar**, configured in settings. The sidecar reads and hashes those bytes itself, which is what makes DAT verification possible.
- The owner's **folder-picker UI and host-enforced path confinement are not used**. The container mount is the boundary, and that must be stated plainly in the setup docs rather than implied to be enforced.
- Consequently `permissions.folders: "read"` in `manifest.json` was **inert**: it granted a capability this runtime cannot exercise, and declaring it misrepresented what the plugin does. It has been removed.

The hosted alternative stays open for a *separate*, read-only plugin if a future need appears, but not for anything that must verify content.

## Consequences

Accepted:

- No sandbox memory cap, so streaming DAT parsing and one-pass hashing of large files are feasible.
- The sidecar is ordinary Python, which is where `providers/` and the DAT ingestion design already live.
- Operators must run a container or process and give it a volume. That is more setup than a hosted plugin, and it is the cost of being able to verify.
- Secrets arrive through `/ether/configure` and must be stored by the sidecar; they are not fetched per use from the host.

Rejected:

- **Hosted, to gain the folder picker.** It cannot read bytes, so it cannot verify. The picker is not worth an unverifiable library.
- **Split runtimes.** Two implementations of the same catalogue and the same verification rules would drift, and the verification rules are exactly what must not drift.

## Follow-ups

1. **Done:** `folders: "read"` was removed from the manifest, since declaring a capability the runtime cannot exercise misrepresents the plugin.
2. **Ready to revisit, with evidence:** `folders.hash` and the `file` playable-source pattern shipped in v0.3.10, so a hosted local-file scanner could now identify and play files. Two facts keep this a revisit rather than a switch. Both services are **hosted-only** — the SDK returns "requires the hosted runtime" for every folder-hash call — so taking them means giving up this runtime, not adding to it. And the 256 MiB synchronous ceiling stands, though background `hashStart` jobs have no ceiling, which is why the size argument that once made this a blocker is gone ([upstream contract](../upstream/contract.md#01--foldershash)). The question is now only whether a hosted rewrite is worth losing `providers/` and streaming DAT parsing. **[hosted-runtime.md](../archive/hosted-runtime.md) measures it**: the sandbox fits a local-file library and a packed hash index, and it cannot verify a provider download, because that needs the whole file and the caps are 32 MiB of memory and 10 MiB per fetch.
3. Document the mounted-path requirement, including that the mount *is* the security boundary, in the setup wizard copy.
4. **Remember the second hosted-only loss:** `rule_condition` and `ranking_step` are hosted-only too. Ether's own TypeScript sidecar example strips both when switching to the remote runtime, noting that hot-path contributions require the hosted runtime. So this plugin cannot contribute condition types to Ether's global rule engine — filters live in kind facets, settings fields or a ViewSpec page instead ([filters.md](../archive/filters.md)).

## References

- [sources.md](../sources.md) — the built-in source surface, verified.
- [dat.md](../archive/dat.md) — why hashing is unavoidable.
- `internal/plugins/contract.go`, `internal/plugins/host.go`, `sdk/examples/local-folders/`.
