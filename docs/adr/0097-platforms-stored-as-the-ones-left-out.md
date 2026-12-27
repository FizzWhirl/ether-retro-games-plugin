# ADR-0097: The owner's platform choice is stored as the platforms left out

- **Status:** Accepted (2026-12-19)
- **Date:** 2026-12-19
- **Related:** [ADR-0096](0096-dos-from-the-total-dos-collection.md) (DOS, the platform that showed it),
  [ADR-0073](0073-a-lost-platform-is-unlisted-everywhere.md), `hosted/src/settings.ts`
  (`leftOutPlatforms`), `settings.schema.json`, `docs/upstream/contract.md` ("Settings")

## Context

The catalogue's first setting was `platforms`, a `multiSelect` of the platforms to import, every
buildable one by default. Ether stores what the owner saves (the guided setup's catalogue step saves
it too), so from then on the stored list is the platforms the plugin offered **on that day**, less the
ones the owner unticked. A platform a later version adds is in no saved list. DOS (ADR-0096) was
added after owners had saved: it was never ticked, so it was silently left out of their catalogues,
and nothing told the owner it existed.

The two cases the stored list could not tell apart are "added after the owner saved" (should be kept)
and "unticked by the owner" (should stay out). What Ether lets the plugin know (contract, "Settings"):

- The plugin only **reads** settings (`settings.get()`); it cannot write or migrate a stored value.
- `/ether/configure` is called when the owner saves, but also with the stored settings whenever a
  runtime opens (`deliverSettings`), so it is not a reliable "the owner saved" signal.
- The drawer draws a `multiSelect` from the stored value; options come from `/ether/options/{key}`.

## Decision

**Store the platforms left out, not the platforms kept.** The setting is now `platformsLeftOut`, a
`multiSelect` answered by `/ether/options/platformsLeftOut` (every platform the catalogue can build),
default `[]`. A platform is kept unless it is in that list. A platform a later version adds is in no
one's list, so it is kept; a platform the owner picked stays out until they remove it.

`leftOutPlatforms(settings)` replaces `chosenPlatforms`; `ingestable(leftOut)`, maintenance, the
catalogue page and the RomM API's platform list all read it.

No backward compatibility (unreleased): the `platforms` key loses its reader and its field. Ether keeps
a stored key the schema drops and shows it under the drawer's Advanced tab; on the test instance it is
cleared by hand, and an owner who had unticked platforms picks them again under the new setting.

## Considered and rejected

- **Record the platforms the list was saved against** (in KV) and keep any platform outside that
  record. The plugin has no save signal it can trust (`/ether/configure` also runs on every runtime
  open), and the drawer would still draw the new platform unticked while the catalogue kept it, so the
  owner's next save of any other change would drop it without their deciding to. More state, and a
  drawer that does not show what is imported.
- **Keep both lists** (kept and the set seen): two settings the owner must keep consistent, and the
  drawer cannot hide one.

## Consequences

- The drawer shows the truth: an empty "Platforms to leave out" means everything is imported, including
  platforms added later.
- An owner who wants only a few platforms picks every other one to leave out. That is the price of a
  new platform reaching every catalogue by default; the default (everything) needs no picks.
- A platform renamed in a pin bump (a new slug) is kept even if its old slug was left out; such a
  rename is rare and is the pin bump's to note.
