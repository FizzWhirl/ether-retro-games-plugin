# ADR-0112: What an upgrade keeps from v1

- **Status:** Accepted (owner, 2026-12-24). It binds from 1.0.0, and `AGENTS.md` ("What an upgrade keeps") follows it since 2026-12-27
- **Date:** 2026-12-23
- **Related:** [ADR-0085](0085-saves-are-each-viewers-own.md) (viewers' records), [ADR-0076](0076-the-catalogue-built-once-and-downloaded.md) (the built catalogue), [ADR-0087](0087-follow-finished-ether-releases.md) (which Ether)

## Context

Before v1 the plugin has no installs to protect, so a changed format is dropped and rebuilt. From v1 on,
other people's installs hold things nobody can rebuild for them: saves, states, settings, passwords.
Most of what the plugin stores is still rebuildable, and carrying old shapes of that would cost code for
nothing. So the rule has to say which is which.

## Decision

**1. Every upgrade from 1.0.0 or later to any newer version works in one step**, with nothing to press and
nothing lost from the *Kept* row.

| | What | On a format change |
| --- | --- | --- |
| **Kept** | Settings keys, their values and secrets (`settings.schema.json`) | Migrated |
| **Kept** | Each viewer's records and the durable bytes they name: saves (`save:`), states (`state:`), devices (`device:`), per-game data (`romuser:`), play sessions (`play:`), gallery screenshots (`shot:`), collections and favourites (`collection:`) | Migrated |
| **Kept** | Platform and game ids, since devices and the records above hold them | See 4 |
| **Kept** | The shape of a playback ticket's scope (`sources/ticket-scope.ts`), which Ether stores | Both shapes read for one minor version |
| **Kept** | That the owner pressed Build, and the guided setup's progress (`build:v1:started`, `setup:`) | Migrated |
| **Rebuilt** | Catalogue, indexes, published listings, proofs, caches, health counts, logs, leases: every other key | New version in the key; the old one is deleted |

A key is *Rebuilt* only if the plugin can make it again by itself. A new key is put in one row or the other
in `docs/architecture.md` when it is added.

**2. How a kept format changes.**

- Adding an optional field is not a format change: readers already accept a record without it.
- Anything else gets a new version in the key and a function from the old record to the new one. A read
  that finds no new record looks for the old one, converts it and writes it. The old record is deleted
  only once the new one has been written and read back.
- A record that cannot be converted is left where it is and noted on the Game catalogue page's
  *Problems* tab. It is never deleted.
- A settings key is not renamed for tidiness. When one must change, the new key's reader falls back to
  the old key. A removed choice means its nearest remaining one, stated in the changelog.
- These functions stay until the next major version, which may drop them for versions older than the
  last minor of the major before it.

**3. Defaults.** A changed default applies to new installs and to owners who never set the key. It goes in
the changelog under *Changed*, saying how to keep the old behaviour.

**4. Ids.** `identityKey` and `platformId` do not change within a major version. That is not enough: a game
whose title changes, or that is folded into another, loses its id, and a save made under the old one is
no longer shown beside the game. Measured on the published catalogues: 772 of 353,680 ids gone from
`catalogue-39` to `-43`, and 671 of 373,133 from `-43` to `-44` (2026-12-18 to 19; each step included code
changes, so a plain daily build should move fewer). So **before 1.0.0** the catalogue build compares
itself with the last published one and publishes each former id and the id that now holds the same file
(by SHA-1), across every platform, in `catalogue.json` (`hosted/scripts/catalogue-former-ids.ts`). The
pairs carry over from build to build. The plugin reads a viewer's record, and a device's request, under
either (`sources/former-ids.ts`). Checked on `-43` to `-44`: all 670 ids gone were followed. An id whose file is gone keeps its records, unlisted.

**5. The built catalogue.** A release `catalogue-<format>` that a published plugin version reads is never
deleted or changed in shape. The workflow builds only the newest format, so an install left on an older
version keeps working from its last build and stops getting new games.

**6. Ether.** `minEther` rises only in a minor version, never a patch, and the changelog says so.

**7. Going back** to an older version is not supported: it may not read what the newer one wrote. The
operating guide says to take an Ether backup before an upgrade.

**8. How it is held to.**

- Each release that changes a kept format adds a fixture of the version before it: its settings and
  viewer records with made-up values (`hosted/scripts/take-upgrade-fixture.ts`, run on that version). A test
  puts every fixture under today's code and compares what a device then sees (`hosted/test/upgrade.test.ts`);
  it also fails when a line of `kept-keys.txt` is in no fixture.
- The gate fails when a settings key, or the prefix of a kept record, disappears with no fallback for it
  (`hosted/scripts/check-kept.ts`, its list `kept-keys.txt`).
- The release checklist installs the last published version, uploads a save and a state, upgrades over it,
  and downloads both.

## At 1.0.0

- Done 2026-12-24: the former-id list of 4, and the gate's check. The test instance holds no `save:v1:*` or
  `state:v1:*` record any more.
- Done 2026-12-27: the fixture script and its test, `AGENTS.md`'s rule, and the code that was left only for
  records of earlier builds.
- Take the first fixture from 1.0.0 itself: in the commit that sets the version, delete the one taken from the
  build before it and run the script.

## Consequences

- Catalogue and index work stays as free as it is now: most changes bump a version and rebuild.
- Changing a viewer record costs a conversion, a fixture and a test.
- An upgrade that changes the catalogue format leaves the old listing up until the new one replaces it.

## Not chosen

- **Migrate everything.** A catalogue is about 135 MB and downloads in minutes; converting it is more
  code and slower than fetching it.
- **One migration run at start-up.** A device may ask before it finishes, and a run cut off half-way has to
  be resumed. Converting on read has neither problem.
