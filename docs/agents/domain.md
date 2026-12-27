# Domain Docs

How the engineering skills should consume this repo's domain documentation when exploring the codebase.

## Before exploring, read these

- `GLOSSARY.md` at the repo root, if present.
- Relevant records in `docs/adr/`, if present.
- `docs/upstream/contract.md` before touching the manifest, availability, facet declarations, or local files. It records what Ether was verified to do at the pinned commit, and it is the only place those shapes may be stated. It is long: read its head, then search it for the host call or field you need.

If these files do not exist, proceed silently. The domain-modeling skill creates them when terms or decisions are resolved.

## Layout

This is a single-context repository:

- `GLOSSARY.md` at the repository root.
- `docs/adr/` for architecture decision records.

## Use the glossary's vocabulary

Use terms as defined in `GLOSSARY.md`. If a needed concept is missing, reconsider whether it is project terminology or record the gap for domain modeling.

## Flag ADR conflicts

Surface contradictions with existing ADRs rather than silently overriding them.

A conflict caused by an upstream change is not a silent override: amend the ADR
with the new evidence and the date (see the 2026-11-14 amendment in
`docs/adr/0004-catalogue-universe-and-availability.md`, where Ether kept
unavailable items visible while the ADR had chosen default-hide), and link the
verified row in `docs/upstream/contract.md` that settles it.
