# ADR-0029: Box art from the libretro-thumbnails repositories on GitHub

- **Status:** Accepted; amended 2026-12-12 by [ADR-0081](0081-metadata-built-into-the-catalogue.md): the listing is read by the catalogue build, not by installs (decisions 2–5 now describe the build's one call per platform, authenticated with the workflow's token; an install makes no listing call and keeps no listing, wait or fallback)
- **Date:** 2026-11-21
- **Numbering:** another branch may also have taken 0029; renumber this one if it lands second.
- **Related:** `hosted/src/sources/artwork.ts`, `hosted/src/intake/publish.ts` (`Published.art`),
  `hosted/src/intake/platform-state.ts` (`publishWork`), `hosted/src/intake/maintain.ts`
  (`artTriedKey`), [ADR-0027](0027-publish-only-what-changed.md)

## Context

Cover art is a string match of a game's title against one platform's list of box-art file names, and
the published item (and the RomM API's `url_cover`) carries a URL the client fetches itself. Both the
list and the images came from `thumbnails.libretro.com`: an Apache autoindex per platform at
`/<System>/Named_Boxarts/`, cached a week in KV.

Measured 2026-11-21: that server's root index is empty, and every image path tried answers 404
(MAME and Game Boy among them, with a browser User-Agent too). Argosy logged 190 covers rejected as
"no decodable image". Whether the outage is temporary is not known.

The same files are the `libretro-thumbnails` GitHub organisation's repositories, one per system. Checked
the same day, without authentication:

- `raw.githubusercontent.com/libretro-thumbnails/<repo>/HEAD/Named_Boxarts/<file>` answers 200
  `image/png` for real files whose names hold `#`, `%`, `&`, `'`, `+`, `~`, `;`, `!`, `$`, `=`, `@`,
  `,`, brackets and non-ASCII, percent-encoded as Python's `quote` does. A space must be `%20`: a `+`
  is a literal plus and answers 404. `HEAD` resolves to the default branch, which is `master` for most
  repositories and `main` for five (Arduboy, Atari 8-bit Family, NEC PC-88, Philips CD-i, Sharp X1).
- `GET api.github.com/repos/libretro-thumbnails/<repo>/git/trees/HEAD:Named_Boxarts` answers the
  directory's entries in **one** call (a `<ref>:<path>` tree-ish), with `truncated: false` for the
  largest platform (NES: 13,896 entries, 4.27 MB of JSON — inside `http.fetch`'s 10 MiB). A missing
  repository or path answers 404.
- Unauthenticated, the API allows **60 requests an hour per IP** and says so in `x-ratelimit-limit`,
  `x-ratelimit-remaining` and `x-ratelimit-reset` (epoch seconds). A spent budget answers 403 (a
  secondary limit may answer 429 with `Retry-After`). The API refuses a request with no User-Agent.
- The repository is the system name with spaces replaced by underscores for 73 of the 75 systems the
  plugin maps. Two were renamed: `Atari - 8-bit` → `Atari_-_8-bit_Family`, `NEC - PC-8001 - PC-8801` →
  `NEC_-_PC-88`. The API redirects the old names; raw URLs are not relied on to.

## Decision

1. **Images:** `raw.githubusercontent.com/libretro-thumbnails/<repo>/HEAD/Named_Boxarts/<file>`. The
   plugin never fetches them, so no network permission is needed for this host on their account (it
   is declared already, for DATs).
2. **Listing:** the GitHub tree call above, one per platform, cached a week in KV under a new key
   (`art-listing:v2`), so every listing stored from libretro — including empty ones — is invalidated.
   `api.github.com` is added to `permissions.network`.
3. **The budget is respected, never guessed at.** A 403 or 429, or a success reporting
   `remaining: 0`, stores a "wait until" (`art-listing:wait`, from `x-ratelimit-reset`, else
   `Retry-After`, else an hour) and no listing call goes to GitHub until then. A browse still fetches at
   most four listings per request; maintenance's cover sweep shares the shape sweep's cap of 16
   platforms a slice. A library of 75 platforms spends about 75 calls a week.
4. **No answer is stored unless it is a real, non-empty list.** A failure, a rate limit or an empty
   answer is never written, and an empty record already stored is read as absent. Fallbacks, in order:
   the libretro autoindex when it lists files (the same file set); the platform's expired listing; the
   previous build's libretro listing (`art-listing:v1`, the same names, read only). Covers built from
   the last are used but not reported as current.
5. **The cover source is a publish fingerprint.** `Published.art` records `ART_SOURCE`, or empty when
   the covers came from the last fallback or from nothing. Maintenance's phase 1 republishes a
   platform whose record does not say `ART_SOURCE` — no re-import — and ADR-0027's per-item hash then
   upserts exactly the items whose `art` changed. A platform still waiting on a listing is retried
   hourly (`maintain:v1:art-tried:<slug>`), not every slice. A platform already current whose listing
   cannot be refreshed is left alone rather than republished without covers.

## Consequences

- Existing installs fix their covers on the next maintenance passes after the upgrade, sixteen
  platforms a slice, with one GitHub call each. Past 60 calls in an hour the rest wait for the reset
  and are published from the previous build's listings meanwhile.
- The plugin now depends on GitHub's unauthenticated API budget, which is per IP: other unauthenticated
  API traffic from the same address (not raw file downloads) shares it.
- If `thumbnails.libretro.com` comes back, it serves only as a listing fallback; URLs stay on GitHub.
  Changing `artUrl` again means changing `ART_SOURCE`, which republishes every platform's covers.
