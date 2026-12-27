# ADR-0115: Minerva's lists are read in a job's own time, monthly, and packs count as copies

- **Status:** Accepted
- **Date:** 2026-12-24
- **Amends:** [ADR-0114](0114-limits-follow-the-owners-storage.md) (the button for updates and DLC)

## Context

- **Minerva's large lists were never read.** Measured 2026-12-24 by `curl`, Minerva sends a page slowly, whatever
  the compression: Game Boy Color 2.4 MB in 19 s, Game Boy Advance 3.8 MB in 37 s, Mega Drive 4.3 MB in 36 s,
  Nintendo DS 8.1 MB in 52 s, NES 7.4 MB in 63 s. The plugin gave a list 12 s, and Ether ends `http.fetch` at 60 s
  at most. About 55 platforms had no Minerva index, and the page said "Minerva's file list could not be read"
  every six hours, also for platforms Minerva has no set for.
- **A list once read was never read again**, except by a play.
- **The Game catalogue page undercounted.** A file loose inside a pack ZIP is held by its CRC-32 and size
  (ADR-0100). Downloads and 1G1R ask those; the page's count did not. Game Boy showed 733 of 1,704 games with a
  copy, and 1,606 had one.

## Decision

1. **A list is downloaded into the cache** (`fetchToCache`, five minutes at most; PlayStation 2's 12.6 MB took 126 s), parsed from there and deleted.
   Maintenance starts lists only in the first 12 s of its turn, so a slice can pass its 20 s by one list:
   about a minute more on the test Mac, where Ether runs scheduled jobs at background priority.
2. **Each platform's lists are read again after 30 days** (`minerva:due:v1:<slug>`), after a day when one of its sets
   failed, and after six hours when none could be read. The old index answers meanwhile. A platform with no set is no
   failure, and a failure is dropped from the page once the lists are read.
   A turn may always fetch one torrent, and a platform that still gets nowhere waits six hours. Before, PlayStation 3's
   fourteen stored lists used up the torrent's reserved 8 s every turn, and every platform after it waited for ever.
   A torrent read for one set keeps the file lengths of every disc platform's set in it: seventeen sets of four
   platforms share one uploader's torrent of 46,012 files, 44 s to read each time.
3. **The count asks the packs too**, after the games are read, one bucket at a time. A platform is counted again soon
   after its Minerva lists are read.
4. **Build asks the debrid about updates and DLC**, in its first call, and the button is gone. A Build the owner
   presses is a foreground call too.

## Consequences

- A play on a platform whose list was never read can wait a minute for it, once.
- Updates and DLC that Ether cannot decide in the background are found only when the owner presses Build.
