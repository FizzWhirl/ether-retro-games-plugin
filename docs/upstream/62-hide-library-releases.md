# libraries: an adapter-only plugin library shows Tabs and Releases settings that no app uses

*Filed 2026-11-28 as [#884](https://github.com/braedonsaunders/ether/issues/884). Checked at `integration/0324` (`cca6a01d0`).
Merged on `integration/0324` as `af34556`; adopted in [ADR-0055](../adr/0055-adopt-what-the-pin-already-holds.md).*

## What happens

A plugin kind can declare `present: {adapterOnly: true}`: its library is served only through the
plugin's own frontend adapter, never to Vela, Plex, Jellyfin, Emby or Silo. Its items need not be
video either (files a client downloads, such as game images). Two parts of that library's page still
offer settings for apps it is never shown in:

- **Tabs** (a tab of the library page, `LibraryTabsSection.tsx`), which says "Vela shows these as
  tabs. Plex, Jellyfin, Emby and Silo show the first rows tab as the library's Recommended page." No
  such app shows this library.
- **Releases** (in Settings, `LibraryReleasesSection`): "Releases are chosen by <plugin>. Only limits
  from rules apply", with the rules that match. For a plugin library the only rules listed are those
  with limits (`ruleHasLimits`, `web/src/lib/qualityRules.ts:43`): `maxHeight`, `maxBitrateKbps` and
  `stereoAudio`, which apply to video playback only.

The owner can edit both, and nothing changes.

## Why

- `LibraryPage.tsx` lists the tabs Browse, Rules, Tabs and Settings for every library.
- `LibrarySettings.tsx` renders `<LibraryReleasesSection library={library} />` for every library,
  with no condition.
- The console already has what it needs to tell: `library.presentations` carries `adapterOnly`
  (`core.Presentations.AdapterOnly`, `internal/core/library.go:655`), and a kind's `media` says
  whether its items are video (`MediaKindMeta.IsVideoTitleLevel`,
  `internal/plugins/manifest_kinds.go`).

## What would help

1. **Hide the Tabs tab while a library's effective presentations are adapter-only.** If the owner
   turns an app on for it, the tab returns.
2. **Hide the Releases section for a plugin library with no video level**, using the kind's
   declared `media`. If `media` unset must keep meaning video, let a kind say its items are not
   played as media (for example `media: "file"`), and hide the section for it.
