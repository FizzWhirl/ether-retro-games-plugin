# Grout validation: what the first runs found

> **Archived 2026-11-19.** Moved from `tools/grout-validation/README.md`. These defects were in the
> deleted Python sidecar (`serve_adapter.py`, the SQLite caches); the hosted plugin has neither. The
> current reference is [docs/README.md](../README.md).

Four real defects that no unit test in this repository could have seen, because
both live in the gap between `handle()` and a socket.

**1. SQLite connections were created on the main thread and read on request
threads.** `sqlite3.ProgrammingError: SQLite objects created in a thread can only
be used in that same thread` — every browse failed with a bare `EOF`. Fixed by
opening the availability index, hash cache, identifier cache and the read-only
DAT index with `check_same_thread=False`. `artwork.py` and `launchbox.py` already
had it; the others had been written before the adapter ran under a threaded
server.

**2. The heartbeat body was being double-encoded.** The adapter returns its body
already encoded as JSON text, which is what Ether's sidecar expects. The first
version of `serve_adapter.py` passed a string through `json.dumps`, so the wire
carried `"{\"SYSTEM\": ...}"` — a quoted string rather than an object. A client
decoding it into a struct gets a zero value and no error.

**3. `load_providers` reports, the resolver wants the units.** The registry
returns a `LoadResult` holding the units and any load errors; it was handed
straight to `resolve_record`, so **every content request in a default build raised
`'LoadResult' object is not iterable`**. Every test passed because they all inject
a plain list — the blind spot a stubbed dependency creates.

**4. The identification cache could not be reopened** (`CREATE TABLE` without
`IF NOT EXISTS`, and positional binding that breaks on a new column). Found while
making languages and tags reachable, not by the harness, but the same class of
"I/O wired but unreachable" defect.
