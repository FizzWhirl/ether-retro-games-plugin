# ADR-0053: A slow download is waited out by Ether, not disguised by the plugin

- **Status:** Accepted
- **Date:** 2026-11-28
- **Related:** [ADR-0016](0016-multi-file-sets-as-stored-zip.md) (*preparing* before any byte),
  [ADR-0026](0026-argosy-compatibility.md), [ADR-0028](0028-temporaries-namespace.md) (503, not 404),
  the research note [audits/2026-11-28-hiding-a-long-download.md](../audits/2026-11-28-hiding-a-long-download.md),
  draft [63](../upstream/63-adapter-download-wait.md)

## Context

A game whose file must be fetched first is prepared by a job, which has taken from about 200 s to
about 25 minutes. Meanwhile Ether's media route answers 503 after 18 s. The owner wants the download
to look seamless on the device, with no change to either client's code.

Read from source (the research note has the files and lines; nothing was run on a device):

- **Grout** fails on the first 503 and never retries. It waits for a response with no limit but its
  Download Timeout (60 minutes by default) and follows 10 redirects.
- **Argosy** retries a 503 up to 30 times with backoff, about 20 to 35 minutes in all, showing
  "Retrying…". A 409, 404 or 501 ends its download.
- **The plugin cannot hold a response open or drip bytes**: a hosted adapter reply is one buffered
  body. A redirect back to its own route is relayed, but an adapter route cannot start the prepare
  job, so a loop would wait for work nobody began; with a job it would hide about 270 s on Grout.
- **Ether can hold a response open**, and both clients wait for one as they stand.

## Decision

1. **The plugin does not disguise the wait.** No redirect loop, and no response that starts before
   the file is verified.
2. **Ether is asked to wait** on an adapter download, for a time the plugin sets on the ticket, up to
   30 minutes ([#887](https://github.com/braedonsaunders/ether/issues/887), draft 63). Until that exists and is in the contract, Grout shows its error and the
   owner downloads again.
3. **A failed fetch stays an error before any byte**, never a file that looks complete. This is what
   rules out headers-then-stall: Grout checks no size or hash.
4. **The wait is hidden up to 30 minutes**, for single files and zipped sets alike. Past that the
   client's error shows. The device shows a download that has not started moving; that is accepted.
5. **Every "not ready yet" answer on a download is a 503**, so Argosy's own retry is never cut
   short. A resolve that ran out of time before the release source was asked now answers pending,
   where it answered an empty list that reached the client as `no_source` (409)
   (`routes/kinds.ts`, `test/viewer-deadline.test.ts`). The six-hour 409 for a set with an unprovable
   disc stays: that failure is real.
6. **Nothing is asked of Grout or Argosy.**

## Consequences

- Nothing changes on Grout until Ether changes.
- Argosy's retry is relied on but has not been watched on a device.
- **A reverse proxy cuts a silent connection at its read timeout** (nginx's default is 60 s), and
  nothing can be sent early without giving up the status. The owner runs none now but may. So the
  wait is to be an owner setting, kept under the proxy's timeout or raised with it; behind a proxy
  left at 60 s, Grout fails as it does today.

## Addendum, 2026-11-28

Ether merged the wait the same day (`de9c35575`, ether#887). Decision 2 is in effect through
[ADR-0054](0054-downloads-wait-for-the-file.md): every download ticket carries the owner's wait.

## Addendum, 2026-11-28 (code review)

Decision 5's out-of-time rule held a download for its whole wait when the owner's indexers were
slow: the search was given all the time the release source needed, so that source was skipped and
the reply was pending on every retry. The search now stops a second early (`RELEASE_STEP_MS`,
`routes/kinds.ts`). Still answered as "no source": a game the index does not hold when the indexer
search itself failed and no release source is on. That is a source that could not be asked, not a
file being prepared, and it is left as it was.

## Addendum, 2026-11-28: pending only for what a job can do

An archive over a job's own download limit (`JOB_FETCH_BYTES`, 2 GiB) was answered "being
downloaded now" by the playback resolve, refused by the job, and answered the same again: a Wii game (a 3.6 GB zip) kept a held download waiting on nothing, and the release source,
asked only when nothing is pending, never got its turn. Such an archive is now "no copy here"
(`intake/resolve.ts`), so the next source is asked.

## Addendum, 2026-12-01: a job that found nothing ends the wait

Decision 5 held a download for as long as the resolve said pending, and a finished resolver job is
started again by the next pending reply (`docs/upstream/contract.md`, "Pending resolve"). So a game no
source has, answered pending for the job to look (#3: every Minerva release in a torrent the debrid
holds without the file), was held for the whole wait with the job rerun every half minute: two
such games sent nothing for ten minutes, where they had been a 409 in about 35 s.

A finished `prepare-item` that leaves a one-file game with no verified copy now records that verdict
(`intake/no-source.ts`), with the owner's sources it looked with. While the verdict is fresh
(`NO_SOURCE_MS`, as long as Ether's longest held download) and the sources are the same, every pending
answer of that game's resolve is a refusal with the job's reason instead, which Ether answers as
`no_source`. Sources still answer first, so a copy found since plays. The first play still goes to the
job; a job still running records nothing; a lapsed verdict, or one made under other sources, is
forgotten and the job runs again. This is the six-hour rule for a set with an unprovable disc
(`setprep`) applied to a one-file game, with a shorter time, because the verdict also covers a fetch error in the job, which may pass.

## Addendum, 2026-12-25: a passing failure is no verdict

The 30 minutes were kept short because the verdict "also covers a fetch error in the job". They no longer
have to: a job that met a failure that may pass records the growing wait of [ADR-0119](0119-a-failure-that-may-pass-waits-and-grows.md) instead, none after the
first. A search that ran whole and found nothing still refuses for `NO_SOURCE_MS`.
