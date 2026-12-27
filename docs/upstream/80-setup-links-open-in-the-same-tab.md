---
labels: enhancement
---

> Filed 2026-12-26 as [#2034](https://github.com/braedonsaunders/ether/issues/2034). Checked against `v0.4.2-beta.11`
> (`ce65b53ba`); the same at `v0.4.2-beta.10`.

# Guided setup: a link to another site in a step's text replaces the console

## What happens

A setup step's `body` may hold Markdown links. `SetupLink` (`web/src/pages/libraries/SetupWizard.tsx`)
sends a link into the console through the router, and draws any other link as `<a href={href} title={title}>`
with no `target`. So a link to a site where the owner makes an account or a key opens in the console's own
tab: the setup is gone, with whatever was typed in the step and not saved.

Links to other sites elsewhere in the console open a new tab: a table's link cell (`CellLink`,
`web/src/viewspec/cells.tsx`), the plugin's *Source* link, and *Get an API key*
(`web/src/components/MetadataKeyFields.tsx`). A plugin has no way to ask for it in a step, since only `p`
and `a` are drawn and HTML is skipped.

## To see it

Give a step the body `Get a key from [the site](https://example.com/keys).` and a field for the key. Open the
step, type in the field, and press the link.

## Request

In `SetupLink`, give a link whose origin is not the console's `target="_blank" rel="noopener noreferrer"`, as
`CellLink` does.
