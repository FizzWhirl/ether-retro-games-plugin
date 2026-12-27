---
labels: enhancement
---

> Filed: [#451](https://github.com/braedonsaunders/ether/issues/451) against v0.3.9.
> **Shipped in v0.3.10** (`16053c6`), keeping items visible rather than hiding
> them. Verified shape, and why we do not use it yet:
> [contract #05](contract.md#05--declared-unavailable-items).

## Problem

A catalogue provider knows a title exists but has no way to fetch it, and has nowhere to say so.

Ether's own model handles this well: the release gate hides a catalogue title until a playable release exists, and explains itself — "waiting for a playable release", surfaced through `BrowsabilityReason` with named catalogue rules and discovery scope.

A plugin kind has no equivalent. `PluginItemView.Playable` is computed by the host from the item's resolution state; the plugin cannot declare "this item is known, genuinely unavailable, and here is why". So it must choose:

- **Omit the item.** The library looks complete and hides its own gaps. An owner who knows a game exists and cannot find it has no way to learn that the plugin knows about it too.
- **Include it.** The item looks playable, resolution fails after the viewer has chosen it, and the plugin has taught the owner to distrust the library.

Neither is honest, and the second is worse.

## Proposed change

Let an upserted item carry an availability declaration:

```json
{
  "id": "...", "level": "game", "title": "...",
  "unavailable": { "code": "no_verified_source", "detail": "No source matched the DAT record" }
}
```

with two host behaviours:

- **Default hide**, matching the release gate — the item is absent from browse and absent from counts.
- **Owner opt-in to list with a marker**, so the console (and a frontend adapter) can show it as unavailable with the plugin's reason, the way the release gate does for catalogue titles.

The flag must not be sufficient to make an item resolvable: a plugin claiming `unavailable` and then resolving anyway should be treated as the item being available — the host's resolution result wins, and the declaration is only ever a reason to *hide*, never a claim to trust.

## Why the plugin cannot do this itself

The owner-facing part — the marker, the copy, the reasons, the interaction with discovery scope and viewer rules — is console surface, and a manifest cannot reach it. A plugin's alternative is its own ViewSpec page listing what it cannot serve, which is a separate page nobody visits rather than an explanation where the item would have been.

## What it unlocks

- A plugin can be honest about coverage without a second UI.
- Reason codes stay consistent with Ether's own gate, so "why is this missing?" has one answer shape across catalogue and plugin libraries.
- Frontend adapters inherit it, so a RomM/Jellyfin client sees the same behaviour as the console.

## Fallback if declined

We hide unavailable items and document that an empty library means the providers returned nothing. The information exists; the owner has to go looking for it in our settings page instead of where the item would have been.
