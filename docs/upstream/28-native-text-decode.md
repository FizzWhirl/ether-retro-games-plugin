---
labels: enhancement
---

**Filed as [#556](https://github.com/braedonsaunders/ether/issues/556).**

**The guest has native codecs for base64 and for packed host calls, but none for text, so a plugin
that has to read a JSON file out of an archive spends most of its time building a string in
JavaScript.** Measured on v0.3.14 (`integration/0314`): **130 ms per 37 KiB member**, which is 90% of
the cost of ingesting a platform dump once the host side is fast.

The runtime reports exactly two codecs — `__ether_host_binary` and `__ether_b64_decode` — and **no
`TextDecoder`**. `typeof TextDecoder === "function"` is false in the guest; the plugin's own Test
route reports it, which is how this was found rather than inferred.

## Why it matters

`archive.read` returns bytes. A DAT dump is a ZIP of JSON members, so every member must become a
string before `JSON.parse` can see it. There is no host call that returns text, and no native
decoder, so the guest does it in JavaScript.

Measured inside the guest on a live install, one 240-member slice of the 3DS dump:

| phase | cost |
|---|---|
| `archive.read` for all 240 members (packed crossing) | **0.3 s** |
| `JSON.parse` of all 240 members | 2.3 s |
| our walk over the parsed objects | 0.6 s |
| **UTF-8 decode of the same 240 members** | **31.1 s** |

The decode is **13x the cost of the native JSON.parse of the same bytes**, and the read is now
essentially free.

## What was tried, so it is not repeated

Both obvious JavaScript shapes were measured and both are slow, for the same underlying reason:
QuickJS touches every code unit in an interpreted loop.

1. `out += String.fromCharCode(byte)` per byte — **445 ms** per 37 KiB member.
2. ASCII runs converted with `String.fromCharCode.apply(null, subarray)` in 8 KiB pieces, with only
   the non-ASCII sequences decoded individually — **130 ms** per 37 KiB member. Better, and still
   the dominant cost.

Ether's own TypeScript SDK has the same problem and solves it the same way for base64: `host.ts`
uses `__ether_b64_decode` when present, and falls back to a JavaScript loop. That fallback is what
this issue is about for text.

**Note also**: `sdk/typescript/src/serve.ts:141` calls `new TextDecoder().decode(...)` on a runtime
path. On a guest with no `TextDecoder` that throws, so either that path is unreachable in production
or the reference implementation has the same latent problem.

## Suggested fix

Either, in order of preference:

1. **`__ether_text_decode(buffer)` → string**, mirroring `__ether_b64_decode`: Go owns the UTF-8
   decode and hands back a JS string. This removes the whole cost, and it is the same shape as the
   two codecs that already exist for exactly this reason.
2. **Provide `TextDecoder`** (a minimal `decode()` is enough). The SDK and most published examples
   already assume it, so this also fixes the latent bug in `serve.ts`.
3. **A text variant of the data calls** — `archive.read` with `asText: true` returning
   `{index, member, size, text}` — which is the same win with a larger surface.

Option 1 or 2 makes `archive.read` usable for JSON dumps. Without one, a plugin reading 130,000
dump members spends about **4.7 hours** in the guest turning bytes into strings, on a platform that
can decode them natively in a fraction of a second.

## Context

The plugin reads 25 platform dumps (Hasheous, ZIP of per-game JSON), about 130,000 members total,
averaging 37 KiB. Everything else about the path is now fast: batch reads, packed crossings, native
base64, and `readBytes` sizing all landed in v0.3.14 and were verified working from this side.
