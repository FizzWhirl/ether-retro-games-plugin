# plugins: an adapter download answers 503 after 18 s, so a client that does not retry cannot download anything that needs preparing

*Filed 2026-11-28 as [#887](https://github.com/braedonsaunders/ether/issues/887). Checked at `integration/0324` (`cca6a01d0`).
Merged 2026-11-27 as `de9c35575` (`frontend.streamURL` `wait: {maxSeconds}`); adopted in
[ADR-0054](../adr/0054-downloads-wait-for-the-file.md).*

## What happens

A frontend adapter serves a file by answering 302 to a `frontend.streamURL` ticket. When the item's
resolve answers `{pending, job}`, the media route waits 18 s and then answers 503
(`preparation_pending` or `preparing`, with `Retry-After`), before any byte. The job goes on, and a
later request gets the file.

That suits a player, which retries. A download client is someone else's program speaking someone
else's API, and the adapter cannot change what it does with a 503:

- **Grout** (v5.4.1.0, Go `net/http`) fails the file on any status but 200 and never retries. Every
  download that needs preparing shows "Download Failed!", and the owner has to notice and press
  download again, once or several times. It would wait instead: its client sets no header timeout,
  only an overall one (60 minutes by default).
- **Argosy** (v3.1.1, OkHttp) retries a 503 up to 30 times with backoff, so it gets there by itself.
  It also waits 900 s for response headers on a content request.

Preparations here are often longer than 18 s: a disc image is downloaded and verified by the job
before it can be served, which has taken from about 200 s to about 25 minutes.

The plugin cannot hide the wait itself. A hosted plugin's adapter reply is one buffered body sent
after the route returns, so it cannot hold a response open. A redirect back to its own route is
relayed, but an adapter route cannot start the resolver job (only an action, a schedule or a pending
resolve does), so there is nothing for it to wait on.

## Why

- The request's wait is the constant `DefaultKindPreparingWait` (18 s,
  `internal/plugins/adapters/kindresolver_wait.go`), wired at `internal/app/plugins.go`
  (`PreparingWait`).
- The shared resolve for a play ends at `kindResolveFlightBudget`
  (`2*plugins.ResolverTotal + 5 s`, 55 s; `kindresolver_flight.go`), after which a retry starts a new
  one.
- `frontendadapter/media.go` (`ServeGrant`) writes the 503 through `frontend.WritePlaybackPending`
  before `h.serve`.
- `frontend.streamURL` takes `{partIndex, source, absolute}` and nothing about waiting
  (`internal/plugins/hosted.go`).
- The listeners set no write timeout (`internal/app/frontdoor.go`), so the server side can hold a
  response.

## What would help

1. **A wait the plugin sets on the ticket**: `frontend.streamURL(item, {waitMs})`, bounded by Ether
   (30 minutes would cover what has been measured here). A media open on such a ticket keeps
   resolving (the same flight, started again while the answer is still pending) until the item
   opens, the resolve answers something that is not pending, or the wait runs out; then it answers
   exactly as it does today. Nothing is sent before the item opens, so `no_source` and the other
   errors keep their status, and a client that does retry sees the same 503 as now, later.
2. Or, failing that, **the same wait declared once in the manifest** for a frontend adapter's media
   opens (`frontendAdapters[].mediaWaitMs`), applied to every ticket that adapter mints.

A ticket without the option would behave as it does now, so players keep their 18 s.

**Behind a reverse proxy.** A response held with nothing sent is cut at the proxy's read timeout
(nginx's `proxy_read_timeout` defaults to 60 s), and the client then sees the proxy's 504. Nothing
can be sent early without giving up the status, so the wait has to fit under that timeout. This is
why the plugin should set the figure rather than Ether fixing one: the plugin can offer it to the
owner as a setting, to be kept below their proxy's timeout or raised along with it. It would help
if the docs for the option said so, and if Ether answered its own 503 a little before the wait
runs out rather than at it.

Related, and smaller: a plugin's own `Retry-After` is dropped by the adapter proxy's header allowlist
(`frontendadapter/headers.go`), so an adapter's 503 cannot tell a retrying client when to come back.
Adding it to the allowlist would help the clients that do retry.
