# ADR-0114: Limits follow the owner's storage, people are picked by name, and the owner asks about extras

- **Status:** Accepted; decision 3's button replaced by [ADR-0115](0115-minervas-lists-in-a-jobs-own-time.md)
- **Date:** 2026-12-24
- **Amends:** [ADR-0056](0056-one-pool-for-saves-and-states.md) (fixed state budget), [ADR-0113](0113-a-slot-keeps-its-earlier-saves.md) (fixed screenshot budget), [ADR-0042](0042-updates-and-dlc-as-extras.md) (when the debrid is asked)

## Context

- **Storage.** The owner can raise the plugin's durable quota in Ether (default 1 GiB and 10,000 files, up to a
  quarter of the free disk). States stopped at 768 MiB and screenshots at 128 MiB whatever it was, so only
  saves gained from raising it.
- **RetroAchievements for a household** was typed as `Sam = SamPlays, Alex = AlexRA` in a one-line field. It was
  explained only in that field's help, a misspelt name failed without a word, and renaming a person broke it.
- **Updates and DLC** for PS3 (DLC), PSP, Wii and 3DS were never found: `release_files` answered "host service
  unavailable" at every maintenance. Read at `0e9887a2e`: a maintenance call is a background call, and Ether
  adds no torrent to the debrid account in one. For TorBox that leaves two cases undecided
  (`errBackgroundUndecided`, `internal/debrid/service.go` `acquireOn`): a torrent it holds that is not on the
  account, whose files Ether cannot list (the 3DS set), and one of 100 files or more that its cache check denies,
  since TorBox may hold it as one ZIP the check does not see (the other three).

## Decision

1. **States keep three quarters of the quota and screenshots an eighth**, so saves always have an eighth: the same
   figures as before at 1 GiB. The counts, 1,000 and 500, grow with the bytes to at most 30% and 15% of the
   file quota and 5,000 each (2,000 and 1,000 since [ADR-0118](0118-a-record-is-one-key.md): a record is a KV key). They do not shrink with the bytes. If Ether cannot say, the default is used.
2. **The owner picks each person from Ether's list** in a table on the plugin's settings page (`raPlayers`), stored
   by Ether's viewer id. The card keeps one username, for a server one person uses. Once the table names
   anyone, only the people in it have progress, so nobody is shown another's.
3. **The owner asks about extras** maintenance got no answer for, by pressing **Build** (`askExtras`;
   a button of its own until ADR-0115). A job the owner started is a foreground call, in which Ether
   may add the torrent "if cached". The next maintenance matches the games, and the answer stands for a week.

## Consequences

- The table is not on the RetroAchievements card, because Ether offers no people to a card's fields (v0.4.2-beta.10).
- A Build can leave a set TorBox already holds on the owner's TorBox account. Nothing is downloaded to it.
- After the week a Build asks again; maintenance keeps what was last listed meanwhile.
