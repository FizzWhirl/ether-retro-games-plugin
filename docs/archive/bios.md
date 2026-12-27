# BIOS handling

> **Archived 2026-11-19.** A record of how this project got here, kept for its measurements and
> reasoning — not a description of the current code. Paths such as `providers/*.py` name the deleted
> Python sidecar, and version or route details may be out of date. The current reference is
> [docs/README.md](../README.md).

BIOS files come from the [retrobios RomM pack](https://github.com/Abdess/retrobios), not from an Ether provider and not from the plugin's own provider registry. That is a deliberate exception to how content is sourced elsewhere, for two reasons:

- A BIOS pack ships a **curated manifest** describing exactly which files are expected. That is a different problem from "find this title on a source", and a provider search does not produce it.
- BIOS files are small, few per platform, and never legitimately vary by region or revision the way ROMs do. A pack with a manifest is a better fit than a search.

**The manifest that drives this comes from RomM, not from retrobios** — reason and measurements below. Retrobios supplies the files; RomM supplies the mapping and the hashes. The plugin still bundles nothing.

## What is implemented

`providers/firmware.py` reads RomM's manifest, `GET /api/firmware?platform_id=` answers in the shape `romm.Firmware` decodes, `GET /api/firmware/identifiers` lists the ids, and `GET /api/firmware/{id}/content/{filename}` serves a file from the operator's own BIOS directory **only after its bytes match the manifest**. No manifest means an empty list, which the client reads as "this platform needs none" — the same "nothing measured, nothing hidden" rule the ROM gates follow.

**The manifest is fetched during setup**, as the last step and after the catalogue is settled. A failure there is recorded in `status()["bios"]` and swallowed: a missing manifest must never cost an operator their library, and BIOS support is a bonus rather than the product. An existing manifest is not re-downloaded. `scripts/fetch_bios_manifest.py` does the same thing by hand for anyone who would rather not wait for setup.

Measured on a full run of all 92 sources: **322 s, `bios: 373 files`, no errors**, and the catalogue numbers identical to the run before the step existed (`126,629` games, `53,571` visible, `59,027` with art, `101,135` with text). The step costs nothing measurable and cannot break the run.

Verified through Grout's own client: the BIOS screen for `psx` offers 21 files, pairs them against `grout/bios`' device tables, and resolves each to a path. Serving is gated: a verified copy answers `200` with a `sha1:` header, a tampered copy `503`, an unknown id `404`, and a mismatched filename `404`.

`grout/ui` — the SDL2 package the screens live in — now builds here, which needed `pkg-config` plus `sdl2_image`, `sdl2_ttf` and `sdl2_gfx`. Its screen-logic tests run (`go test ./ui/...`), with two upstream failures that are timezone expectations in Grout's own tests, not our data. The app itself still cannot be launched on macOS: it validates a handheld environment and stops at CFW detection (`/mnt/mmc/Roms` for MinUI, a device probe for muOS). Seeing the actual pixels needs a device or a display session, so that remains the one unverified step.


## Verification manifest

Treat the manifest as a **verification manifest**, not a filename list. Checked upstream on 2026-11-14 against `v2026.11.11`, and three assumptions in the earlier draft were wrong.

**It is not `known_bios_files.json`.** That path does not exist at the pinned tag. The manifest is **`database.json`** at the repository root, 28.8 MB.

**The schema is richer than assumed.** `schema_version` 1, a `generated_at` timestamp, `total_files`, `total_size`, and a `files` object keyed by **sha1**:

```json
"738c7f5f…": {
  "path": "bios/3D Realms/Duke Nukem 3D/DUKE.RTS",
  "name": "DUKE.RTS", "size": 188954,
  "sha1": "738c7f5f…", "md5": "9d29f967…",
  "sha256": "3fbc1d9b…", "crc32": "504086c1", "adler32": "76725c61"
}
```

Five hashes per file, not a name and a hope. It also ships prebuilt indexes — `by_md5`, `by_name`, `by_crc32`, `by_sha256`, `by_path_suffix`, `by_shadowed_alias`, `by_proven_name` — so a lookup is a dictionary access rather than a rebuild.

**There is no platform field** in the retrobios manifest. Organisation is `bios/<Manufacturer>/<Platform>/…`, 327 buckets across 89 top-level directories, and the bucket names are the manufacturer's ("Nintendo/Game Boy", "Sony/PlayStation 3") rather than our slugs. A loose name match reached **77 of the 92 slugs** served when it was measured — the table holds 97 today — but mis-assigns PlayStation 2, PlayStation 3 and PlayStation Vita all to `psx`, so it is not usable as-is.

## Which manifest to use, and why

**RomM's, not retrobios'.** RomM ships `backend/models/fixtures/known_bios_files.json` and its keys carry the platform:

```json
"psx:scph1001.bin": {"size": "524288", "crc": "…", "md5": "…", "sha1": "…"}
```

`<platform_fs_slug>:<filename>` — the platform named in the key, in exactly the slug vocabulary this adapter serves. At tag `5.4.1`, the version the heartbeat reports, that is **374 entries over 53 slugs**, of which **42 are slugs we serve** on the nose. Four more are the same system under RomM's own name, so `BIOS_CANONICAL` files them under ours:

| RomM slug | Ours | |
|---|---|---|
| `super-gb` | `sgb` | Super Game Boy |
| `atari8bit` | `atari800` | Atari 8-bit computer |
| `odyssey-2-slash-videopac-g7000` | `odyssey` | Odyssey 2 / Videopac |
| `msx2` | `msx` | MSX |

That takes coverage to **45 of 52 slugs**. The remaining seven — `64dd`, `mac`, `xbox`, `doom`, `wolfenstein`, `tvc`, `enterprise` — are systems this plugin does not serve at all, and inventing a slug for them would put a platform in the picker with no catalogue behind it.

Mapping can also make two RomM slugs land on one of ours with the same filename, because `msx` and `msx2` share a file. The later entry wins, and that merge is required rather than convenient: `stable_id` is derived from slug and filename, so keeping both would publish one id twice and the client would show a duplicate row.

No mapping table of ours is needed, and nothing is guessed.

It is also the manifest the client is already built around. `grout/bios` keeps its own tables of where each file belongs on a device and `bios.Match` pairs those against whatever `GET /api/firmware` returns, so the server's only job is to say what it holds.

Use retrobios for the **content** and RomM for the **manifest**. `release.json` publishes a `RomM_5.4.1_BIOS_Pack.zip` — 468 files, 0.87 GB, curated for the same version we report — which is the pack an operator would place files from. That is 0.87 GB rather than the 17.34 GB full pack, which is what makes the budget question tractable at all.

Two rules carry over from [dat.md](dat.md). A file is identified by its **hash**, not its name: RomM's manifest gives size plus md5 and sha1. And content is served only after it matches — a wrong BIOS does not fail loudly, it corrupts whatever runs on it, so a near match is worse than nothing.

## Licence and redistribution

Checked, and it is not "MIT, so anything goes". Upstream splits the two kinds of material explicitly:

| Material | Status |
|---|---|
| Scripts, schemas, emulator profiles, documentation, **and the generated `database.json`** | MIT |
| Everything under `bios/` and inside the release packs — BIOS, firmware, keys, ROM sets | **Not licensed.** Third-party manufacturer property; no licence granted or implied |

So ingesting the manifest is permitted, and the plugin still downloads **no** BIOS content of its own and must never bundle or mirror it: a verified file in the operator's cache is the operator's own copy, fetched for their own machine. Upstream's position is that redistribution is good-faith archival use, and it says plainly that this is not legal advice and has not been tested in court. The operator documentation should say that rather than implying the pack is free to pass on, because it is not.

## Downloading the pack: what works, and the wall it hits

Measured 2026-11-16. Two halves, and only one of them is implementable.

**The download works.** retrobios publishes `RomM_5.4.1_BIOS_Pack.zip` at `v2026.11.11` —
**446.9 MB**, 468 files, built against the same RomM release this adapter's manifest comes from,
so its filenames are the manifest's filenames. `hosted/src/sources/bios-pack.ts` fetches it once
into the host blob cache with `http.fetchToCache` (the bytes never enter the guest), indexes the
members by basename, and reads one file out of it on demand in 1 MiB calls. Each file is hashed
as it is read (`hosted/src/sources/sha1.ts`, added because `http.hash` takes a URL and cannot
hash a member of a cached archive) and served only when the digest matches the manifest. Verified
in tests against a 2 MiB member and against a member whose hash is deliberately wrong.

**The serve step cannot work, and this is the same wall as ROM downloads.** A plugin response
body is `json.RawMessage` (`internal/plugins/contract.go`), so a hosted guest can only answer
**text**. `content()` on the ROM side already answers 501 for the same family of reasons, and
`firmwareContent` answers 503. Base64 in a text body would reach the client as base64, which is
not a BIOS. A pack member therefore cannot be handed to a client until a hosted plugin can
return bytes — a stream runtime, or a `Location` forward, which is what the ROM download issue
asks for.

**What that means for the feature as asked.** "Download the required BIOS files for a platform"
needs the *delivery* half, not the fetch half. Until bytes can be served, the pack is groundwork:
the fetch, the index, the verification and the lazy read are all in place and tested, and the
only missing piece is the host's ability to send them on. Wiring the listing to report the pack
as present was tried and deliberately reverted: `missing_from_fs: false` tells the client to stop
asking, and a file the server cannot actually deliver is worse than one it says is missing.

## Lazy per-platform fetch

Resolve BIOS files only when a requested platform or client workflow requires them.

1. Start from that platform's manifest entries; search by filename first.
2. Fetch only candidates that pass both identity stages in [providers.md](providers.md): transfer integrity, then content identity against the manifest.
3. No eager full-pack retrieval. Downloading an entire pack to satisfy one file is not a reasonable cost on a handheld-adjacent service.
4. If a required file cannot be confidently identified, report it as missing. Never substitute a near match — a wrong BIOS does not fail safely.

## Content-addressed permanent cache

Keep verified files in a content-addressed permanent cache. **The 2–3 GB figure this design started with was wrong**, and it was measured rather than re-guessed. Retrobios' own manifest describes 21,938 files totalling **17.34 GB**, though only about 30% is console BIOS — the rest is game-engine and arcade data (MAME 2.6 GB, Doom 887 MB, fba2012 817 MB).

RomM's manifest, which is the one actually used, is a different shape entirely: **632 MB across 52 platforms at `5.4.1`**. And the demand is very uneven:

| Platform | Required |
|---|---|
| `ps2` | **294 MB** |
| `doom` | 219 MB (not a platform we serve) |
| `arcade` | 22 MB |
| `ngc`, `3do` | 13 MB each |
| most of the other 48 | under 1 MB |

So one global cap cannot express it: tight enough to mean anything for a small platform blocks PlayStation 2 outright, loose enough for PS2 warns nobody. The limits are therefore **per platform with a ceiling over the sum** — `DEFAULT_PLATFORM_BUDGET_BYTES` 512 MiB (PS2 fits at 294) and `DEFAULT_TOTAL_BUDGET_BYTES` 2 GiB (the whole set is 632 MB). `budget_report()` states the requirement, names any platform over its own limit, and reports the ceiling separately, because neither check can stand in for the other.

It is a **report, not an enforcement**, and that is deliberate: this plugin never writes a BIOS file, so there is nothing here to evict. What it can do is state the cost before someone fills a disk. Setup surfaces it directly — `status()["bios"]` reads `373 files, 632 MB` — so the number is visible at the moment the manifest arrives.

| Property | Rule |
|---|---|
| Key | Verified content hash, so identical files deduplicate |
| References | Platform and filename recorded separately from the object |
| Eviction | Transient content cache may be evicted freely; a verified BIOS object may not |
| Trust | Only a hash match against the manifest admits a file |
| Provenance | Pack version and manifest revision recorded with each object |

Distinguish this cache from transient provider cache behaviour. A purge of downloaded ROMs must be provably unable to remove a verified BIOS object.

## Pack size variation

Pack size can vary by release because `database.json` is regenerated per tag, and the release packs are rebuilt from it. Regeneration changes the set of known files and therefore the assembled pack.

Practical consequence: a cache built against one release may not match the next. Record the manifest revision with each object, and treat a manifest change as a reason to re-verify rather than assume continuity.

## Failure behaviour

| Case | Result |
|---|---|
| No manifest entry for the platform | Nothing trusted; the requirement is reported as missing |
| Filename matches, hash does not | Rejected, never substituted |
| Pack unreachable | Reported as missing; nothing cached as trusted |
| Budget exhausted | Report the limit; do not evict a verified object to make room |
| Manifest revision changed | Re-verify on next use |

## Open questions

- ~~Confirm the pack layout, manifest path, hash fields, release cadence, and licensing.~~ **Answered 2026-11-14** at `v2026.11.11`: layout is `bios/<Manufacturer>/<Platform>/`, the manifest is `database.json`, hashes are sha1/md5/sha256/crc32/adler32, tags are per-release (`v2026.11.11`, `v2026.11.10`), and the licence splits MIT metadata from unlicensed content. Caching a file the operator fetched is their own copy; redistributing it is not permitted.
- ~~Is a per-platform budget needed inside the global one?~~ **Yes, and it is not optional.** The platform that needs it most proves it: DSi requirements alone are 2.15 GB, larger than the whole original budget.
- Does the manifest cover every platform the plugin serves, or are there gaps that must be reported rather than filled by search? **Partly answered:** 327 `(manufacturer, platform)` buckets exist, and a loose match reached 77 of the 92 slugs served when measured (97 today) — but that match is unreliable at the edges (it assigned PlayStation 2, PlayStation 3 and PlayStation Vita all to `psx`). A real mapping table is needed before this can be reported honestly, and gaps should be reported as missing rather than filled.
- Should engine and arcade content (`bios/Arcade/MAME`, `Id Software/Doom`) be served at all? It is 70% of the pack and none of it is a platform these clients emulate. The current answer is no, which is why the console subset is the figure that matters.

## Further reading

- [plan.md](plan.md) — the BIOS strategy and its upstream verification task.
- [providers.md](providers.md) — the two-stage identity rule applied here.
- [dat.md](dat.md) — the equivalent identity store for ROMs.
