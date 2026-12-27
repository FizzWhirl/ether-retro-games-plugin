# 0061. A BIOS file is fetched when it is asked for

Date: 2026-11-29. Status: accepted.

## Context

BIOS files were served out of one 447 MB pack (`RomM_5.4.1_BIOS_Pack.zip`, retrobios), downloaded
once into the library cache by an owner action. The cache evicts by last open. On 2026-11-29 a few
disc ZIPs pushed the pack out: the record stayed, all 336 files were listed as present, and every
content request answered 503. The owner saw it as BIOS files that did not download.

The owner asked whether the files could be passed through instead of cached.

## Decision

Each file is fetched from its own address when a client asks for it, and the pack is gone.

- The retrobios repository holds every file at `bios/<maker>/<platform>/<name>` and its
  `database.json` names each by SHA-1. `hosted/scripts/emit_bios_paths.py` keeps the manifest's
  files from it in `hosted/src/sources/bios_paths.ts` (352 paths, 30 KB), pinned to the tag the
  manifest is pinned to.
- A content request fetches that one file into the library cache
  (`raw.githubusercontent.com`, already permitted), compares the SHA-1 Ether reports with the
  manifest's, and answers with the cached blob. A file that does not match is deleted and refused.
- The blob is remembered by SHA-1 (`bios:v2:file:<sha1>`) and checked with a one-byte read before
  it is reused, so an evicted file costs its next request one fetch.
- A file is listed as present when the repository holds it.
- The pack, its job (`/ether/job/download-bios`), the owner action and its place in the metadata
  job are deleted.

It is not a pure pass-through. An adapter reply is JSON, a cached blob, or a redirect on Ether's own
origin (`frontendadapter/headers.go`, `copyRedirect`, at the pin), so the bytes go through the cache
on the way. What changes is that nothing has to stay there.

## Consequences

- Measured on the test instance (0.59.18): all 336 listed files downloaded with the manifest's
  SHA-1, 70 s for the lot four at a time, median 0.6 s and at most 5.5 s a file.
- No owner step before BIOS works, and no 447 MB download for one boot ROM.
- A BIOS request needs GitHub to be reachable unless the file is still cached.
- One manifest entry has no file of its digest and size in the repository and stays listed as missing.
- Moving the manifest or retrobios tag means regenerating `bios_paths.ts`.
