---
labels: bug
---

> Filed 2026-11-22 as [#688](https://github.com/braedonsaunders/ether/issues/688). Drafted 2026-11-22 against v0.3.16 (`2bc7c71d0`) and `main` (`dfbdedb78`):
> `internal/plugins/host.go` (`openFetchWithOptions`, the `CheckRedirect` set there) changed in
> `697a777b1` ("support origin-confined headers on http.hash and derived secrets"). No open or closed
> issue mentions it.
> **In v0.3.17** (tag `15b186afa`, released 2026-11-21, a day before this was filed): `697a777b1` is an
> ancestor of the tag and `openFetchWithOptions` is unchanged from `dfbdedb78`, so the regression is
> in the release this plugin is pinned to. Open.

**plugins: `http.fetch` and `http.fetchToCache` drop credentials on a redirect to a subdomain, a regression from v0.3.16**

## What happens

Since `697a777b1`, `openFetchWithOptions` deletes `Authorization`, `Cookie`, `Cookie2`,
`Proxy-Authorization` and `Referer` on every hop once a redirect leaves the first request's exact
origin (`leftOrigin`, `sameOriginURL`). On v0.3.16 the redirect was followed by Go's own rule
(`shouldCopyHeaderOnRedirect`), which keeps those headers when the new host is the original host or a
subdomain of it.

Many sites serve downloads from a storage subdomain: `https://example.org/download/<item>/<file>`
answers 302 to `https://node123.storage.example.org/items/<item>/<file>`, and the storage node is what
checks the user's credential. On v0.3.16 a plugin that set `Authorization` and `Cookie` for
`example.org` reached the node with them. On `main` the node receives neither, answers 401, and the
plugin has no way around it: `FetchRequest` has no option to stop at the redirect and read `Location`,
so it cannot re-send the credential to the node itself. The same happens through `http.fetchToCache`,
which goes through the same `openFetch`.

Playable sources are not affected: the kind resolver's HTTP client sets no `CheckRedirect`, so a
source's `headers` still reach the storage subdomain. A plugin can stream such a file but no longer
download it itself.

## Example

A plugin signs in to a site and puts the session (an API key pair in `Authorization`, two cookies)
on its own fetches. A members-only file at `https://example.org/download/item/file.7z` worked on
v0.3.16. On `main`, `http.fetchToCache` fails `fetchToCache HTTP 401`, because the redirect to
`node123.storage.example.org` dropped both headers. The only workaround is to find the storage node
some other way (a site-specific metadata call) and ask it directly, which needs knowledge of the site
and breaks whenever the site moves a file.

## Proposed

Either of these restores v0.3.16's behaviour for the case that needs it, while keeping the new rule
for a redirect to an unrelated site:

1. **Keep credentials for a same-site subdomain**, as Go and browsers' cookie scoping do: strip them
   only when the next host is neither the first host nor a subdomain of it (or, stricter, when it is
   not within the first host's registrable domain), and keep stripping on a scheme downgrade.
   `stripCrossOriginHeaders` for `http.hash` can keep its exact-origin rule if that is wanted there.
2. **A per-request opt-in**, for example `FetchRequest.keepHeadersOnRedirect: ["*.example.org"]`
   (each pattern required to be within `permissions.network`), or **a manual redirect mode**
   (`redirect: "manual"`, answering the 3xx with its `Location`) so a plugin can follow the hop
   itself with the headers it chooses. A manual mode would also let a plugin cache the resolved URL.
