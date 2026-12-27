# plugins: a kind's `library.icon` is accepted but never used, and Integrations shows a generic mark for a plugin's catalogue

*Filed 2026-11-28 as [#885](https://github.com/braedonsaunders/ether/issues/885). Checked at `integration/0324` (`cca6a01d0`).
Merged on `integration/0324` as `af34556`; adopted in [ADR-0055](../adr/0055-adopt-what-the-pin-already-holds.md).*

## What happens

A plugin's catalogue card on Settings › Integrations shows the generic source mark, even when the
plugin declares `ether.icon` (shown on the Plugins page and on Apps) or a kind declares
`library.icon`. A plugin can't give a catalogue an icon of its own, different from the plugin's, for
example a plugin with several kinds, or one whose catalogue is a different thing from the plugin.

## Why

- `internal/app/catalogue_sources.go:78` sets a plugin catalogue source's `logo` from the manifest's
  top-level `logo` only (`src.Logo = rec.Manifest.Logo`), the Stremio field. The Integrations card
  (`ConnectedServices.tsx`, the `IntegrationAppCard` for `catalogueGroups`) draws `source.logo`, and
  `SourceIcon` without it.
- `mediaKinds[].library.icon` (`KindLibraryDecl.Icon`) is checked at install
  (`manifest_kinds.go:145`, "must stay inside the package") and listed in the developer reference, but
  nothing reads it. A URL install's `fetchSiblings` (`install.go`) doesn't fetch it, and no route
  serves it.
- The Plugins page and Apps use `Manager.resolveIconURL` / `AdapterIconURL` (`internal/plugins/http.go`),
  which serve `ether.icon` at `/ether/api/plugins/<id>/icon`, and an adapter's own `icon` with
  `?adapter=<key>`.

A plugin can work around it by setting the top-level `logo` to its own icon route, which relies on a
Stremio field and on Ether's URL layout, and gives every kind the same icon.

## What would help

Serve a kind's `library.icon` the way an adapter's icon is served (fetched with the package, for
example `/ether/api/plugins/<id>/icon?kind=<key>`), and fill a plugin catalogue source's `logo` from:

1. the kind's `library.icon`;
2. else the plugin's `ether.icon` (`resolveIconURL`);
3. else `manifest.logo`.
