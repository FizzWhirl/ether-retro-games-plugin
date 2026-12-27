# ADR-0013: Vimm's Lair is not adopted as a source

- **Status:** Rejected
- **Date:** 2026-11-16
- **Related:** [ADR-0002](0002-provider-agnosticism.md), [providers.md](../archive/providers.md)

## Context

An operator asked for Vimm's Lair (`https://vimm.net/vault`) to be built in as a source, and for
"the best way to search it for content when doing a game search".

It was measured on 2026-11-16 rather than judged from reputation, because the answer decides
whether this is a feature or a refusal.

**Search works, and it is good.** `GET /vault/?p=list&q=<title>` returns 200, `robots.txt` is
`Disallow:` with nothing listed, and the results table is regular enough to parse without a
guessing heuristic. One result row carries:

- the system (`GBA`, `SNES`, `PS1`, …), the game id in the href (`/vault/<id>`), the title,
- the region as a flag image with a `title` (`USA`, `Europe`, `Japan`),
- a rating (`9.01`), and
- the languages (`en es fr de …`).

A test query for one popular series returned 200 rows across 4 pages with all of that intact.

**Every detail page is behind a CAPTCHA.** `GET /vault/<id>` does not return the game page. It
returns status **404** with a Cloudflare Turnstile challenge in the body:

```html
<script>function onTurnstileSuccess(token) { document.forms['turnstile-form'].submit(); }</script>
<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>
<form id="turnstile-form" action="/vault/<id>" method="POST">
  <div class="cf-turnstile" data-sitekey="…"></div>
```

Confirmed on two separate ids, and with a browser user agent, and against
`/vault/<system>/<id>` and `?p=profile&id=` variants — none of which serve the page. The download
URL is only reachable after the challenge's token is posted back, so a download requires a human
solving a Turnstile.

## Decision

**Not adopted.** A source that can list games but cannot fetch one is not a source: it would put
rows in the console that resolve to nothing, which is the exact failure
[ADR-0004](0004-catalogue-universe-and-availability.md) exists to prevent.

This is also the case [ADR-0002](0002-provider-agnosticism.md) draws a line around. Its rule is
that the plugin "names no source" and ships at most one general provider, because a source named
for a particular catalogue turns the repository into a guide to locating it. Vimm's Lair is a
specialist ROM site, not a general library, so even without the CAPTCHA it is the kind of source
ADR-0002 leaves to an operator to supply. The technical block and the design principle point the
same way, which is why this is a refusal rather than a deferral.

## Consequences

**Accepted:** no Vimm rows, ever, and the operator is told why rather than left wondering.

**Rejected alternatives:**

- **Scraping around Turnstile.** Solving or outsourcing the challenge is circumventing an access
  control the site put there deliberately, and it would break without notice.
- **Shipping a `cf_clearance` cookie the operator pastes in.** Turnstile clearance is bound to a
  browser fingerprint, an IP and a short lifetime, so it would fail within hours and look like a
  plugin bug.
- **Using Vimm for metadata only** (region and languages) while another source supplies files.
  It would be a second, worse copy of what OpenVGDB already provides by hash, with no credential
  and no scraping — see [ADR-0011](0011-bulk-metadata-sources.md).

## What would change this

Nothing plugin-side. If Vimm's Lair ever publishes a documented, credential-free API, the
question reopens on its technical merits — and then ADR-0002 still has to be satisfied, which
means it would be an operator-supplied provider rather than a bundled one.
