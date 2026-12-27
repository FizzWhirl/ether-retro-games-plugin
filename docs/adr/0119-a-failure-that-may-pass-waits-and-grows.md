# ADR-0119: A failure that may pass is tried again soon, for a wait that grows

- **Status:** Accepted
- **Date:** 2026-12-25
- **Amends:** [ADR-0016](0016-multi-file-sets-as-stored-zip.md) (how long a set's mark stands),
  [ADR-0053](0053-wait-out-a-slow-download.md) (the one-file verdict),
  [ADR-0059](0059-a-discs-own-archive-served-whole.md) (a refused archive),
  [ADR-0070](0070-the-listing-names-the-quicker-copy.md) (the size in a ticket)
- **Related:** `sources/retry-wait.ts`

## Context

Every place that remembers "this copy did not work" remembered a busy server the same way as a wrong file,
or did not remember it at all. Each case below was reproduced on the memory host, 2026-12-25:

- One 503 or 429 for one disc marked the whole set, and it was refused for six hours. The server was well again
  the next second.
- One 503 for a set's own archive refused it for six hours.
- A locked database or a full cache while a file was taken out of an archive was read as "holds no such file",
  and the good archive was passed by for a week.
- A listed CHD or trusted archive that answered 404 or 503 was remembered nowhere. Every resolve answered
  *pending* and every job fetched it again, until the client's wait ran out, and the listing went on naming it.
- A one-file game fell back to another copy of another size than the one listed.

## Decision

1. **Two kinds of failure.** What was read and found wrong, or is gone from its address (404, 410), is a verdict and
   keeps its long time. So is what the same bytes meet every time: an archive whose data is damaged, and a file over a
   fixed limit of the owner's. What may pass is 408, 425, 429 and 5xx, a locked database, a full cache, an evicted
   copy, a dropped connection.
2. **One wait for the second kind** (`nextWait`): none after the first failure, then 2, 10 and 30 minutes, 2 and 8
   hours, and a day for each more in a row. The first has none because Ether still holds the download, and its next
   resolve runs the job again: one bad answer costs seconds. A day with no further failure starts the count again.
   **No wait is longer than the same place's verdict**: a one-file game is refused at most half an hour, a set or a
   disc's own archive six hours. A day is reached only by one copy, which the other
   sources are asked instead of.
3. **While a copy waits, its ticket is refused with the reason and the time**, not answered *pending*, and the
   listing names the game's other copy. Nothing asks the server meanwhile.
4. **A ticket says the size that was listed** (`quicker:<size>`). When the copy chosen now has another size the
   ticket is refused, so the client asks for the listing again: a listed size is the size served (Argosy
   refuses a smaller disc). A disc's own archive (`archive:<disc>`) is served only at the size its entry declared.
5. **A list that could not be read keeps the old one.** Minerva's index, when a server failed while it was built, is
   built again after half an hour instead of a day, from the last lists; a torrent that is no whole torrent
   leaves a platform's updates and DLC as they were. A list gone from its address (404) is an answer, and its set is dropped.
6. **An archive that was fetched and could not be read is counted** (`noteUnread`), because each try may download it whole.
   A failure of Ether's that may pass makes it wait as above. An error nobody has listed, or a list of files that cannot be
   read (a server's error page answered as the archive), is a verdict at the third (`UNREAD_TRIES`); failures that may pass, before or between, are not counted towards it.
7. **A game published as a ZIP of CHDs is published as its cue sheets and tracks again** when one of its CHDs failed three
   times in a row (`GIVEN_UP_TRIES`), and as CHDs by a publish more than a day after its last wait.

## Consequences

- A set, disc or game refused after a real miss is refused as long as before.
- A copy that never answers is asked about once a day at most, after seven failures in a row; a game that has no other
  copy, twice an hour at most, and only while someone wants it.
- An archive is classified where its error is caught (`archiveFailure`), since the same words differ by call: data that ends
  early is a dropped connection in a download and damage in an archive already held. Whether a set or a one-file game met a
  failure that may pass is told from the job's note (`mayPass`), which also names files. So only whole phrases of
  Ether's and Go's count, each listed in the [contract](../upstream/contract.md); a new wording is a verdict until it is added.
- The stored records changed shape, so `setprep`, `nosource`, `remote` and `whole` have new versions. The old keys are left to
  be cleared by hand.
