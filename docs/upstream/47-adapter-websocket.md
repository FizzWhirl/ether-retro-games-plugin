---
labels: enhancement
---

> Draft, not filed. Drafted 2026-11-21 against v0.3.16 (`2bc7c71d0`) and `main` (`5521241e7`):
> `internal/plugins/frontendadapter/proxy.go` (`proxyHandler`) and `headers.go`
> (`forwardedRequestHeaders`, `forwardedResponseHeaders`) are the same in both. No open or closed
> issue mentions WebSockets for frontend adapters.

**plugins: a frontend adapter cannot accept a WebSocket, so a client that keeps one open retries forever**

## What happens

A plugin frontend adapter is strictly request/response. `proxyHandler` reads the body, makes one
`CallStream` (or `Call` for a hosted plugin), and writes a status, headers and a body. Nothing
hijacks the connection, the `Upgrade`, `Connection` and `Sec-WebSocket-*` request headers are not on
the forwarded allowlist, and a plugin cannot set them on its answer. So a client that opens a
WebSocket to an adapter always gets an ordinary HTTP answer (usually a 404) instead of a `101`, and
the plugin has no way to accept the socket, or even to refuse it in the protocol's own terms.

Ether already serves sockets for its own frontends (`internal/frontends/mediabrowser/socket.go`
uses `coder/websocket`), so the machinery exists; it is only not offered to plugins.

## Why it matters

Several of the server APIs plugins emulate keep a socket open beside their REST surface for push
notifications, and their clients treat a failed handshake as a network error, not as "this server has
no socket". A client built on socket.io, for example, reconnects with backoff indefinitely (1 s
doubling to a 60 s cap, with no attempt limit), and only stops when the server *connects* the socket
and then refuses the namespace with a `CONNECT_ERROR` packet. Over a plain HTTP answer that refusal
can never be sent. The result is a request to the adapter about once a minute for as long as the
client app runs, a log line each time, and no way for the plugin to end it short of misreporting its
server version so the client never tries.

## Example

An Android client of a self-hosted game server opens `/<prefix>/ws/socket.io/?EIO=4&transport=websocket`
on the server's `/devices` namespace, WebSocket transport only, to hear "an install was queued for
this device". Behind an adapter it logs `connect error, retrying: … websocket error` roughly every
minute. The feature it serves is optional, and the plugin implements none of it, but the plugin
cannot say so: the client gives up only on a `CONNECT_ERROR` with `{"message":"disabled"}` sent over
an open socket.

## Proposed

Let an adapter declaration opt in to WebSocket paths, and relay each socket as a sequence of ordinary
plugin calls, so a hosted plugin needs no long-lived instance:

1. A manifest field on the adapter, for example `websocketPaths: ["/ws/"]` (prefix match). Only those
   paths are upgraded, after the adapter's normal authentication and rate limit, so existing adapters
   are unchanged.
2. On the upgrade, call the plugin once with the request (method `GET`, path, query, the usual viewer
   headers) and a marker such as `X-Ether-Socket: open` plus a connection id. Its answer is either a
   refusal (any non-2xx status, sent as the HTTP answer instead of `101`) or a list of text frames to
   send once the socket is open, and optionally `close: {code, reason}`.
3. Each inbound text frame becomes one call (`X-Ether-Socket: message`, same connection id, frame as
   the body), answered the same way: frames to send back, and optionally a close.
4. A call `X-Ether-Socket: closed` when the client goes away, so the plugin can drop any state it
   keeps for that connection id.

Server-initiated pushes (a plugin sending a frame without a client message) would need a further
host call, for example `frontend.socketSend(connectionId, frame)`, and could be left for later: steps
1-3 are enough for a plugin to complete a protocol handshake and refuse or acknowledge a feature
cleanly, which stops the reconnect loop. Ether would answer WebSocket control frames (ping/pong)
itself so they cost no calls; a heartbeat a protocol sends as an ordinary text frame (Engine.IO's
`2`/`3`, for one) stays the plugin's, which is why a long-lived socket needs the push call above.
