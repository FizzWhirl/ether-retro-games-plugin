# hosted/ — the plugin

The whole plugin: TypeScript that Ether runs in its hosted (QuickJS) runtime. How it is built is in
[docs/architecture.md](../docs/architecture.md); what Ether provides it, in
[docs/upstream/contract.md](../docs/upstream/contract.md).

## Working on it

```sh
npm ci
npm run check    # typecheck, layers, docs, the bundle is current, then the tests — the gate CI runs
npm run build    # write dist/plugin.js, the file manifest.json points Ether at
npm test         # the tests alone: offline, no fixtures to fetch
npm run dev      # the routes over HTTP on an in-memory fixture
```

Node 22.18+ runs the TypeScript directly (type stripping is on by default from 22.18); `npm ci` is only for the typechecker. Ether loads
`dist/plugin.js` as built here and bundles nothing itself, so a stale bundle is a plugin that installs
and then runs last week's code — `npm run check` fails on one.

`node src/dev-server.ts --port 8791 --live genesis` serves one real platform's catalogue, ingested
from the network, which is what `tools/grout-validation` and `scripts/validate_client.py` are pointed
at to test more than a two-game fixture.

## Layout

```
src/entry.ts, plugin.ts   the global `handle`, and the route table
src/routes/               one module per surface: romm, kinds, jobs, owner, envelope
src/intake/               maintain, publish, resolve, budget, platform state, saves, states, devices
src/sources/              DATs, Hasheous dumps, ingest, the packed index, verify, r-Roms, metadata, BIOS
src/providers/            indexers and providers (ADR-0014): archive.org, NoPayStation, Minerva, your indexers
src/romm/                 the RomM payload and its handlers
src/testing/memory-host.ts  an in-memory Ether that really hashes and inflates; outside the guest's graph
scripts/build.mjs         the bundle
scripts/emit_pinned.py    sources/pinned.ts from ../dat-sources.json (a test fails on drift)
scripts/emit_bios.py      embeds data/known_bios_files.json
scripts/*_probe.ts, …     measurements against the live network
```

## Probes

Each talks to the real network and prints what it found, because a bug here has more than once looked
exactly like a correct zero. They share `src/testing/probe-host.ts`: real `fetch`, guest-shaped cache and
archive answers, real KV.

| Script | Answers |
| --- | --- |
| `ingest_probe.ts <slug>` | Does one pinned source ingest, and how fast |
| `romm_probe.ts <slug> <title>` | Ingest → search → detail → content, as a client walks it |
| `search_download_probe.ts <title> <slug>` | Resolve through the real provider, download, recompute the digest |
| `trace_title.ts <title>` | One title from catalogue record to playable source, inside the real deadline |
| `minerva_probe.ts <slug> <title>` | A Minerva set hands Ether a `release` with a magnet and member file |
| `coverage_probe.ts`, `digest_coverage*.ts` | How many sets answer, and how many files carry a published digest |
| `index_probe.ts`, `collection_probe.ts` | Whether a set index beats a title search |
| `throughput_probe.ts`, `live_check.ts` | Budget headroom, and a live pass over the routes |
| `hasheous_parity.ts` | Converter output against a reference |

Earlier measurements, and the reasoning behind the inline limit and set index, are in
[docs/archive/hosted-readme.md](../docs/archive/hosted-readme.md).
