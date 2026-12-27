---
labels: enhancement
---

> Filed: [#660](https://github.com/braedonsaunders/ether/issues/660) on 2026-11-21. Drafted 2026-11-21 against v0.3.16 (`2bc7c71d0`) and the v0.3.17 preview (ether#655, `ebb3a14a`):
> `internal/plugins/remote_hash.go` (`HashRequest`, `computeRemoteHash`) and the hosted `secret.*`
> services are the same in both. No open or closed issue asks for this.
> **Released in v0.3.17** (tag `15b186afa`, 2026-11-21; `697a777b1`): `HashRequest.headers` with `{secret:<name>}` expansion, stripped on a redirect off the first origin, and `secret.set`/`secret.delete` for derived secrets. Re-read at the tag; the issue is closed. Not used yet ([ADR-0033](../adr/0033-adopt-ether-v0.3.17.md)).

**plugins: `http.hash` cannot send request headers, so a file that needs authentication cannot be hashed**

## What happens

`http.hash` lets a plugin get the digests of a remote file without the bytes entering the guest, up to
64 GiB (`RemoteHashMaxBytes`). For a file larger than the plugin's cache quota it is the only way to
check one. But the request takes only `url`, `algo` and `expectSize`, and `computeRemoteHash` sends
fixed headers of its own (`Accept-Encoding`, and `If-None-Match` / `If-Modified-Since` for a
revalidation). A file whose host needs a credential (a session cookie, an `Authorization` header) answers
401 or 403, and there is no way to give it one.

A plugin can already authenticate its other fetches: `http.fetch` and `http.fetchToCache` take
`headers`, and a playable source's `headers` are expanded with `{secret:<name>}` (`kindstream.ExpandHeaders`)
when Ether opens it. So an authenticated file can be streamed, and downloaded when it fits the cache, but
not hashed. Above the cache quota (2 GiB by default) it cannot be checked at all.

## Example

A public archive restricts some items to signed-in users: on one large collection about one item in
seven, and half of the sets a particular plugin reads from it. The plugin signs in, gets a session
(two cookies and an API key pair), and sends them on its own fetches. A restricted multi-gigabyte disc
image can be streamed with those headers on the source, but `http.hash` fetches it anonymously, gets
401, and the plugin has no way to verify the file before serving it.

## A second, smaller gap

A credential a plugin *derives* (a session token got by signing in with a stored password) cannot be
put in the secret store: hosted plugins have `secret.get` but no way to write one. So the only way to
give Ether those headers for a source is to embed the values, and they are then stored in plain text in
the resolution and candidate caches for as long as those keep an answer. `{secret:<name>}` exists for
exactly this, but only for secrets the owner typed in.

## Proposed

1. **Accept `headers` on `http.hash`**, with the same `{secret:<name>}` expansion sources get, sent
   through the same `openFetch` rules as `http.fetch` (grant checks, SSRF guard, redirect policy). They
   need not be part of the cache key: the digests describe the bytes at the URL, and the ETag
   revalidation already guards against a change.
2. Optionally, **let a plugin write a secret it owns** (for example `secret.set(name, value, ttl?)`,
   restricted to names the manifest declares, or a separate plugin-written namespace), so a derived
   session can be referenced as `{secret:<name>}` from source headers and `http.hash` instead of being
   stored in the clear.
