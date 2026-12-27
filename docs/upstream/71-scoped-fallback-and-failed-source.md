# plugins: a source-scoped stream link's `fallback` leaves its scope, and a scoped source that fails is never reported to the plugin

*Draft, not filed. Checked at v0.3.28 (`9e06f652a`), 2026-12-02. Follows #895.*

## What happens

A frontend adapter can mint a stream link that names one of the resolver's sources:
`frontend.streamURL(item, {source})`. Ether resolves the item with that `source`, opens only the
source whose id matches, and on failure answers the client with an error. The plugin is not told
(`OpenKindPartSource`, `internal/plugins/adapters/kindresolver.go`).

Since #895 the link may add `fallback: true`. When the named source fails, Ether falls back to the
item's ordinary resolution (`openItemByteSourceExcluding`, `kindresolver.go:3001`), in this order:

1. the item's saved resolution from an earlier unscoped open (`GetPartResolutionForOpen`, kept in the
   database across restarts);
2. the stored candidates of an earlier unscoped resolve, less the failed id;
3. the plugin's resolve, with no `source` and the failed id in `client.exclude` (`:3703`).

Steps 1 and 2 do not call the plugin.

## Why it matters

A scoped link can stand for one exact file whose name and size the client was already told. For
example, an adapter lists a game as a particular archive and its download link names the source that
serves that archive whole. The same item's unscoped resolution may well be a different file (another
format, the uncompressed original), and is what Ether saves after a play in Ether's own apps. With
`fallback: true`, a failed open of the scoped source can therefore be answered with that other file
under the name and size the client expects. A client that checks the size refuses it; one that does
not saves the wrong bytes. Without `fallback`, the client gets an error, and the plugin can only guess
that the open failed from being asked again soon (which a cancelled and retried request also causes).

The plugin often has a second copy of exactly the same file (the same archive from another host)
that it could offer on such a failure, if it were asked with the scope still attached.

## What would help (any one)

1. **A scoped fall-back that keeps the scope.** For example `fallback: "scope"`: when the named
   source fails, skip the saved resolution and the stored candidates, and resolve again with the
   same `source` and the failed id in `client.exclude`, so the plugin can answer with another copy
   of the same file, or with nothing.
2. **Let a scoped answer list more than one source for the scope**, in order (for example ids
   sharing the ticket's `source` as a prefix, or a `scope` field on each source), and open them in
   turn as an unscoped answer's sources are.
3. **A failed-source notice**: an event or a field on the next resolve (`client.failed`, with the id
   and the error class) when an open of a source the plugin named failed, for scoped links at least.

Option 1 or 2 also spares the client the failed request; option 3 alone fixes only the plugin's
guess.
