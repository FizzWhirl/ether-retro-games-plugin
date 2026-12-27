# Grout client validation

Drives the adapter with **Grout's own client code** instead of `curl`. The tests
call `handle()` directly, which proves routing but never
the wire: JSON struct tags, the query serialiser, and the URL builders are all
bypassed that way.

## Running it

```sh
# 1. Serve the adapter over a real socket (from hosted/). Drop --live for the
#    two-game in-memory fixture.
node src/dev-server.ts --port 8787 --live genesis &

# 2. Drop this package into a Grout checkout at the pinned version.
git clone https://github.com/rommapp/grout /tmp/grout
cd /tmp/grout && git checkout v5.4.1.0
mkdir -p cmd/validation && cp /path/to/main.go cmd/validation/

# 3. Run it.
go run ./cmd/validation http://127.0.0.1:8787
```

The local servers stand in for Ether's proxy (`hosted/src/testing/ether-proxy.ts`): every request
needs a token except a POST to a pairing route and a GET of the heartbeat, and every pairing is
approved at once. So the tool
signs in first, by a pairing code and by the device flow, and sends the token with everything after.
Against a real Ether (base `http://<Ether>/romm`) a person approves: set `GROUT_PAIRING_CODE` to a
one-time code made on Connect apps (`?pairing=code`), and `GROUT_DEVICE_WAIT_SECONDS` to how long to
poll while the owner approves the user code the tool prints (`?pairing=approve`, operating.md,
"Pairing a device"). The uncredentialed heartbeat is checked first, as Grout sends it.
`node hosted/scripts/serve-fixture.ts` (base `http://127.0.0.1:8790/romm`) also serves the download
redirect; the dev server does not, so its download checks answer 404.

## What it covers

`romm.Client` by the routes Grout actually calls: heartbeat, platforms, a
paginated listing with no gaps or repeats, the `summary`/`url_cover`/`metadatum`
fields, `GetFullArtworkURL`, `GetScreenshotURL`, `GetMarqueeURL`, and by-hash
agreement with the listing.

## What it found

Its first runs, against the deleted Python sidecar, found four defects no unit test
could see — threading in the SQLite caches, a double-encoded heartbeat, a resolver
handed the wrong type, an un-reopenable cache — all in the gap between `handle()`
and a socket. The write-up is in
[docs/archive/grout-validation-findings.md](../../docs/archive/grout-validation-findings.md).

## What a fixture cannot offer is skipped, not failed

A catalogue with no descriptions reports `SKIP this catalogue carries no enrichment`
rather than six failures, and a game no source holds reports `SKIP no provider
supplies this game`. Both are correct server states; reporting them as defects
would train the reader to ignore the output.

## The binary download check

`/api/roms/{id}/content/{fs_name}` fetched through Grout's own `ArtFetcher`, then
hashed and compared with the DAT record. A 200 with the wrong bytes is worse than a
503, because it looks like success.

Verified end to end on a fixture: HTTP 200, the bytes' SHA-1 matching the DAT.

## Running the app itself, not just the client

Everything above drives `romm.Client`, which proves the wire but not the screens. The
app can be started on a desktop machine too, and it is worth knowing how because it is
not obvious: Grout validates a handheld environment and refuses to start without one.

```sh
# Build dependencies the SDL2 packages need (macOS):
brew install pkg-config sdl2 sdl2_image sdl2_ttf sdl2_gfx

# Tell it which firmware it is pretending to be, and where that firmware's
# directories live. MINUI and MUOS both honour BASE_PATH, which is the only way to
# point it at a writable tree on a machine that has no /mnt/SDCARD.
mkdir -p /path/to/base/Roms /path/to/base/Bios
CFW=MINUI BASE_PATH=/path/to/base SDL_VIDEODRIVER=dummy go run ./app
```

With `SDL_VIDEODRIVER=dummy` there is no window and no way to read the frame back —
gabagool's renderer is internal and exposes no pixel access — so this proves the
screens *initialise and fetch*, not what they look like. Observed against this
adapter: the app starts, logs no errors beyond `Unknown MinUI device type`, and
issues `GET /api/platforms`, which is the platform-selection screen loading the
catalogue. It then waits for input that a dummy driver cannot deliver.

For pixels, run it with a real video driver on a machine with a display. `go test
./ui/...` covers the screen logic headlessly, and passing `TZ=UTC` matters: two of
Grout's own UI tests assume a non-DST zone and fail by an hour under
a zone with daylight saving.
