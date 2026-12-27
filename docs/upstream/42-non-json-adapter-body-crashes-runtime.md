---
labels: bug
---

> Filed: [#645](https://github.com/braedonsaunders/ether/issues/645) on 2026-11-21. Drafted 2026-11-21 against v0.3.16 (`2bc7c71d0`), which is also `main` (`0537672ad`) on that date:
> `internal/plugins/frontendadapter/proxy.go`, `frontendadapter/adapter.go`, `internal/plugins/hosted.go`,
> `internal/plugins/contract.go`, `internal/plugins/manager.go` and `internal/plugins/wasm/wasm.go` are
> identical at both. No open or closed issue reports this. #628 (fixed for v0.3.17, not yet public)
> changes how a call *timeout* is counted; a request that cannot be encoded is not a timeout, so it
> is not clear that fix covers this.
> **Fixed for v0.3.17: every adapter request carries `bodyBase64` and `contentType`; an encoding failure answers 415 and is never a crash.** Reported 2026-11-20/21 by the maintainer on the issue. Released in **v0.3.17** (tag `15b186afa`, 2026-11-21), re-read at the tag; the issue is closed.

**plugins: a non-JSON request body to a hosted plugin's frontend adapter is counted as a plugin crash and closes its runtime**

## What happens

A frontend adapter passes the client's request through to the plugin with "any method" (the
`/ether/v1/frontend/{key}/…` row in `docs/plugin-kinds.md`). The docs never say the body has to be
JSON, but for a hosted plugin it does. The body is read as raw bytes and placed in
`plugins.Request.Body`, a `json.RawMessage`. The hosted runtime then `json.Marshal`s the whole request
to pass it to the guest. For a body that is not valid JSON, the marshal fails before the guest is
called, and `Manager` handles that error as it would a crash:

- the client gets `502 adapter unavailable` immediately;
- the call log records something like `json: error calling MarshalJSON for type json.RawMessage:
  invalid character '-' in numeric literal`;
- the plugin's runtime is closed, which cancels its running action jobs and remote hashes;
- a failure (with a restart) is recorded toward the crash policy, so five such requests in ten
  minutes disable the plugin.

The plugin never sees the request and can do nothing about it. Any client of the adapter can trigger
it with a normal request, and every repeat counts again.

How each body is handled today:

| Body the client sends | What the hosted plugin gets |
|---|---|
| Empty | No `body` field (`omitempty`). Fine. |
| Valid JSON (`{"a": 1}`, `123`, `"x"`) | The parsed JSON value, compacted, so the original bytes are not kept. |
| Anything else: `multipart/form-data`, `application/x-www-form-urlencoded`, plain text, binary, whitespace only | The call fails before the guest runs, and it counts as a crash as described above. |

A hosted plugin has no other way to receive a non-JSON body. The guest ABI has no base64 or bytes
field for requests, and the TypeScript SDK's `RawRequest.body` is `unknown` with no content-type
handling. Other paths already carry bytes: the tunnel transport for remote plugins sends the body
base64-encoded (`TunnelFrame.body` in `sdk/typescript/src/serve.ts`), and `FetchRequest.Body` and
`FetchResponse.Body` in `contract.go` are `[]byte`, which JSON encodes as base64.

## Example

A client of a hosted plugin's frontend adapter uploads a file the way its protocol requires:
`POST` with `Content-Type: multipart/form-data; boundary=…`, about 200 KiB, well under the cap. The
body starts with `--boundary`, which the JSON encoder reads as a malformed negative number. The
client got `502` in about 0 ms. The plugin's call log showed `invalid character '-' in numeric
literal`, and every job the plugin was running at that moment was cancelled. A client that retries
an upload a few times disables the plugin for every other client, including playback.

## Where

- `internal/plugins/frontendadapter/proxy.go:64-76`, `proxyHandler`: `readBody(r)` reads the raw bytes
  and puts them in `plugins.Request{… Body: body}` whatever the `Content-Type`. `readBody`
  (`:120-133`) caps the body at `MaxRequestBodyBytes` (`adapter.go:57`, `1 << 20`, 1 MiB), and a
  larger body gets `413`.
- `internal/plugins/frontendadapter/proxy.go:101-117`, `call`: a hosted runtime has no `CallStream`
  (`ErrStreamUnsupported`), so the request goes through `Manager.Call`.
- `internal/plugins/contract.go:636`: `Body json.RawMessage `json:"body,omitempty"``.
  `internal/plugins/wasm/wasm.go:75` is the same type on the guest-facing `wasm.Request`, which
  `hostedRuntime.Call` (`internal/plugins/hosted.go:210`) fills from it.
- `internal/plugins/wasm/wasm.go:820-824`, `CallDetailed`: `json.Marshal(req)` fails, because a
  `json.RawMessage` that is not valid JSON fails `MarshalJSON`. It returns `&Error{Status:
  StatusError}`, which is the same class as a guest error.
- `internal/plugins/manager.go:633` (`rt.Call`) and then `:656-669`, `callOnce`: any error that is not
  a cancellation or `wasm.ErrPoolBusy` falls into the crash branch, `m.closeRuntime(pluginID)` (`:663`,
  which also runs `cancelActionJobs`) and `m.recordFailure(ctx, pluginID, rec.Error, true)` (`:664`).
  `recordFailure` (`:764`) disables the plugin at five failures in ten minutes.
- `internal/plugins/frontendadapter/proxy.go:195-204`, `writePluginError`: the error maps to `502
  adapter unavailable`.

## Proposed

1. **Deliver any body a hosted plugin can read.** When the body is not valid JSON, or the content type
   is not JSON, send it base64-encoded with its content type, for example `bodyBase64` and
   `contentType` alongside `body`. That is the naming `docs/plugin-kinds.md` already uses for raw
   archive reads. Better still, always offer the raw bytes in that field for adapter routes, so a
   plugin that needs the exact bytes (multipart boundaries, signatures) has them even when they
   happen to parse as JSON. The SDK can then expose them as a `Uint8Array` on `RawRequest`. The 1 MiB
   cap still applies, so this stays small. Base64 adds a third to the size of what is copied into the
   guest.
2. **Never count a host-side encoding failure as a plugin crash.** A request Ether cannot encode
   never reached the guest. It should not close the runtime, cancel jobs or call `recordFailure`.
   Answer it on its own: `415 Unsupported Media Type` (or `400`) to the client, with a call-log
   entry, and nothing else. Classifying the `json.Marshal` failure in `CallDetailed` as a distinct
   error (like `ErrPoolBusy`) and excluding it in `callOnce` would cover this and any other host-side
   encoding error.
3. **Document the body contract** in the frontend-adapter row of `docs/plugin-kinds.md`: what a
   hosted plugin receives for JSON, non-JSON and empty bodies, and the 1 MiB request cap.

The second is the urgent part. Until it is done, any client can turn off a hosted plugin with a
request in a format the plugin did not expect.
