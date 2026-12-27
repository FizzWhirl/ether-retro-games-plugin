---
labels: enhancement
---

> Filed: [#449](https://github.com/braedonsaunders/ether/issues/449) against v0.3.9.
> **Shipped in v0.3.10** (`16053c6`). The field vocabulary is narrower than the
> request assumed: [contract #03](contract.md#03--library-rules-on-plugin-libraries).

## Problem

Plugin libraries are the only library source without a Rules tab.

`web/src/pages/libraries/LibraryPage.tsx`:

```tsx
const canRules = lib.source !== "plugin";
const tabs = [
  { key: "browse", label: t("Browse") },
  ...(canRules ? [{ key: "rules", label: t("Rules") }] : []),
  { key: "settings", label: t("Settings") },
];
```

Builtin, filter and collection libraries get the full rule editor: up to 32 ordered rules with show/hide, `all`/`any` conditions over genre, keyword, studio, country, language, contentRating, year, rating, votes, popularity and runtime, a show/hide fallback, discovery-only hides, live preview against the real catalogue, and named exclusion reasons.

A plugin library gets none of it — and a plugin library is exactly where an owner most wants it. A plugin that ingests a complete external universe (20k ROM records, a full music catalogue, a scraped archive) hands the owner a firehose with no owner-side way to say "hide Japanese-only releases" or "hide anything before 1990" without the plugin reimplementing rules, its own UI and its own persistence.

## Question, and the likely fix

**Is this deliberate or an omission?** Two possibilities, with different fixes:

- **UI-only gate.** If `librariesConsole` already accepts and stores `rules` for `LibraryPlugin`, and `libraryfilter` is simply not consulted for plugin items, then it is a tab to unhide plus a filter to apply.
- **Enforced server-side.** If plugin items deliberately bypass `libraryfilter` (`simplePluginBrowse`, `pluginLibraryItems`), then rules need to reach the plugin browse path — the same `LibraryExclusion` set, applied by the host rather than the plugin.

Either way the requested behaviour is the same:

> A plugin-source library gets the Rules tab, evaluated with the same `core.LibraryExclusion` rules as every other library, with the same preview and the same exclusion reasons.

If the second case applies, note that `filterPluginTitles` in `experience/plugin_libraries.go` is already the place where per-title policy is applied to plugin items, which suggests the seam exists.

## Why the host should own this, not the plugin

- **Semantics already exist.** A plugin inventing its own filter syntax duplicates an 11-field vocabulary, its operator UI and its translation strings.
- **The preview is the hard part.** "Shown by rules" / "Hidden by rules" browsing over the real catalogue is a substantial UI investment, and it exists.
- **Portability.** An owner who has learned rules for one library expects them everywhere.
- **Consistency of explanation.** Exclusion reasons should be the host's, so a title is absent for one stated reason across the product rather than a different reason per library source.

## What it unlocks

Owner-level inclusion and exclusion for plugin catalogues, at zero cost to the plugin's manifest. For us it replaces an entire settings-and-facets story: platform, region, language, decade and popularity filters all become library rules.

## Fallback if declined

Plugins expose filters themselves — declared `browse.facets` for browsing, settings fields for pruning at ingest, and a ViewSpec page for anything richer. Three places instead of one, and every plugin does it differently.
