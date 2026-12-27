---
labels: bug
---

> Filed: [#452](https://github.com/braedonsaunders/ether/issues/452) against v0.3.9.
> **Shipped in v0.3.10** (`16053c6`); this repository's manifest validates against
> it with zero errors. Verified shape and what we changed:
> [contract #06](contract.md#06--manifest-schema).

## Problem

`schemas/plugin-manifest.v1.json` does not describe content-kind manifests. It has no `content` kind, no `ether.contributes.mediaKinds` and no `ether.contributes.frontendAdapters`.

Ether's own Go validator accepts all three — `internal/plugins/manifest_kinds.go`, `internal/plugins/contract.go`:

```go
CapCatalogProvider Capability = "catalog_provider"
CapKindResolver    Capability = "kind_resolver"
CapFrontendAdapter Capability = "frontend_adapter"
```

and `studio/templates_kinds.go:templateContentKind` ships a manifest that the published schema rejects.

The consequence is that an author who validates their manifest with the shipped schema — which is the obvious thing to do — gets errors for a manifest that installs correctly. The resolved schema is then either ignored (no validation) or hand-patched (worse). We ended up writing a purpose-built checker against the Go rules in `internal/plugins/` instead of using the schema, which is one file every content-kind author will end up duplicating.

## Proposed change

Regenerate the schema from the Go structures, and keep it honest with a test rather than by hand:

- Include `content` in the `kind` enum, plus any other kinds present in `plugins.Kind*`.
- Include `mediaKinds[]` (`levels`, `fields` with `type`/`indexed`, `present`, `browse` with `sorts`/`facets`/`search`/`searchFields`/`liveSearch`, `sync`, `cache`, `match`) and `frontendAdapters[]`.
- Add a test that parses each `studio/templates_*.go` manifest and asserts the shipped schema accepts it. A template the schema rejects is a bug by definition, and the test costs one table walk.

If regenerating is more than a session's work, the cheapest useful increment is the `kind` enum plus `mediaKinds` — that covers the initial-validation failures authors hit first.

## Why it matters for us

Our CI validates the manifest with a hand-written checker against the Go rules. Whenever Ether's manifest rules change, the checker is a second implementation that can drift — and it already diverges on one point: it does not know whether a `$ref` settings file is a JSON Schema or Ether's own field list, so it checks neither.

## Fallback if declined

We keep `scripts/check_manifest.py` and say in our README that the shipped schema does not cover content kinds. Every other content-kind author finds this out separately.
