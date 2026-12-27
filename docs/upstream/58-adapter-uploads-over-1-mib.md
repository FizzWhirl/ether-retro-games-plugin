# frontendadapter: request bodies are capped at 1 MiB, so a client cannot upload a save or save state larger than that, and a plugin has nowhere durable to keep one

*Filed 2026-11-27 as [#856](https://github.com/braedonsaunders/ether/issues/856). Checked at `integration/0323` (`1b7451892`).*

## What happens

A frontend adapter that serves a game-library client's save sync receives uploads as multipart bodies.
Common files are larger than 1 MiB: a PlayStation memory card or save state is several megabytes, a
Nintendo 64 or GameCube state 16 MB or more, a PS2 memory card 8 MB. Ether refuses each with `413
request body too large` before the plugin is called, so the client keeps the file and retries.

## Why

`proxyHandler` reads the whole body into memory with a fixed cap (`MaxRequestBodyBytes = 1 << 20`,
`internal/plugins/frontendadapter/adapter.go:57`, `readBody` in `proxy.go:276`) and hands it to the guest
as `bodyBase64` (#645). Raising the constant alone would only move the problem: the body crosses into the
guest as base64, and a plugin's durable store is KV (50 MiB and 10,000 keys for everything it keeps),
while the blob cache evicts least-recently-opened blobs, which is wrong for a save.

## What would help

1. **A per-route body limit the manifest declares** (for example `frontendAdapters[].uploadPaths:
   [{path, maxBytes}]`, capped by the host, say 64 MiB), with the body **streamed into the plugin's cache
   and handed to the guest as a blob reference and size** instead of `bodyBase64`, so nothing large
   crosses into the guest. Multipart could be split by Ether into one blob per file part plus the text
   fields.
2. **A durable blob namespace**: a media kind (or `cache.put` option) whose blobs are never swept or
   evicted and count against their own quota, so a plugin can keep user data such as saves larger than
   KV allows. `cache.delete` already lets the plugin free them.

Either half alone helps: the first lets uploads arrive, the second lets them be kept.
