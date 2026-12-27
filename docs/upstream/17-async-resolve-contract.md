> Filed: [533](https://github.com/braedonsaunders/ether/issues/533) against v0.3.12.

---
labels: enhancement
---

**A kind resolver on the viewer path gets five seconds, and there is no way to say "this needs
longer".** Resolving a catalogue item to playable bytes is inherently a search plus one or more
remote document reads, and no amount of care keeps that inside five seconds on a slow day.

## The deadline

`internal/plugins/manager.go` lists the prefix explicitly, so it never reaches the `default`
arm:

```go
case strings.HasPrefix(path, "/ether/v1/kinds/"):
        if strings.HasSuffix(path, "/resolve") || strings.HasSuffix(path, "/match") {
                return 5 * time.Second
        }
        return 10 * time.Second
...
default:
        return 30 * time.Second
```

`wasm.ViewerRequestPath` names the same prefix, so the two agree.

## Measured, live

Against archive.org from a hosted plugin, resolving one Game Boy title:

| | |
| --- | --- |
| Candidate search plus ~30 `/metadata` reads | **13.6 s** |
| One single `/metadata` response | **21.1 s** |
| Typical single `/metadata` response | 0.18–0.68 s |
| Payload per response | 523 KB for a 1,905-file item |

Against a five-second deadline the 13.6 s run is not slow, it is killed, and the caller gets
nothing. The 21.1 s response is worse: it is one call, so a between-call budget check cannot
help, and no guest-side mitigation exists because `http.fetch` has no per-request timeout a
caller can set.

## Suggested fix

Any one of these makes the situation workable; the first is the smallest and the most useful:

1. **Let a resolver answer "not yet".** A documented reply such as
   `{"pending": true, "retryInMs": 2000}` tells the host to call again rather than treating the
   answer as final. The work becomes legal without leaving the viewer path, and the host keeps
   control of the retry schedule. This also gives a plugin a way to build a cache on first use
   instead of paying for it inside one call.
2. **A per-request timeout on `http.fetch`.** Small, and it stops one slow upstream response from
   consuming the whole budget. It does not make slow work legal, it only makes failure legible.
3. **An asynchronous resolve**: accept a call that returns a job handle the host drives, in the
   shape `/ether/action/` already uses for continuation jobs.

## What a plugin does instead today

It pre-computes an index so the viewer path does a key lookup, and refuses or bounds the rest.
That is real work, it is measured elsewhere, and it is entirely compensation for a five-second
window into which none of the underlying operations fit.

## Note on the timeout figures

The 21 s response is archive.org's, not an artefact of asking for too much: the item metadata
endpoint returns every file with every field and offers no field filter, and the same request
took 1.8 s minutes later on the same payload. Upstream variance is exactly why a per-call
timeout matters more than a per-call budget.
