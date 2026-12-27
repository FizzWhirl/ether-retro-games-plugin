---
labels: bug
---

> Filed 2026-11-22 as [#699](https://github.com/braedonsaunders/ether/issues/699). Drafted 2026-11-22 against v0.3.17 (tag `15b186afa`, commit `5521241e7`):
> `third_party/qjs/context.go` (`NewString`), `third_party/qjs/value.go` (`String`, `JSONStringify`),
> `internal/plugins/wasm/js.go` (`__ether_host`, `handle`). The same code is in `fastschema/qjs`
> master. No open or closed issue in either repository mentions it.

**plugins/wasm: every string passed into or out of a hosted JS plugin is never freed, so instances grow without bound**

## What happens

Two leaks in the vendored QuickJS binding mean that every byte of every string crossing the plugin
boundary stays in the instance's linear memory for as long as the instance lives:

1. **Into the guest.** `Context.NewString` copies the Go string into guest memory with `malloc`
   (`Runtime.NewStringHandle`), passes it to `QJS_NewString` (which calls `JS_NewString`, making
   QuickJS's own copy), and never frees the `malloc`ed copy. `js.go` uses `NewString` for every
   `__ether_host` result, for every request (`__ether_dispatch_handle`), and for the hot path's
   batches (`__ether_load_batch`, `__ether_cond_batch`, `cond_match`).
2. **Out of the guest.** `Value.String` and `Value.JSONStringify` call `QJS_ToCString` /
   `QJS_JSONStringify`, which return a `malloc`ed 8-byte pack pointing at a string from
   `JS_ToCString`. The deferred `result.handle.Free()` frees the pack only; the string is never
   released with `JS_FreeCString`. Every response body is read this way (`jsInstance.handle`), as is
   every host call's name and argument JSON (`args[i].String()` in the `__ether_host` and
   `__ether_host_binary` functions).

Linear memory never shrinks, and nothing closes a healthy pool instance, so a plugin that reads
sizeable KV values or returns sizeable responses grows each of its instances until it is discarded,
or until it reaches wasm32's 4 GiB and an allocation fails.

`__ether_host_binary`'s answers are not affected: `newJSArrayBuffer` frees what it allocates.

## Example

Measured with the package's own `LoadJS` and `Plugin.Call` (one instance, `PoolSize: 1`), reading the
instance's `rt.Mem().Size()` after each pass:

| Plugin handler, per call | Per pass | Memory after passes 1–4 |
| --- | --- | --- |
| 10× `__ether_host("kv.get", …)` of a 1.38 MB value, 3 calls a pass | 41 MB of results | 44, 87, 130, 173 MB |
| return a 1 MB body, 5 calls a pass | 5 MB of responses | 8, 13, 18 MB (from pass 0) |
| 10× `new TextDecoder().decode()` of 4 MB, 5 calls a pass | 200 MB decoded | 16, 16, 16, 16 MB |
| 10× `__ether_host_binary("cache.read", …)` of 1 MiB, 5 calls a pass | 50 MB read | 2, 2, 2 MB |

The growth is exactly the bytes crossed through `NewString` / `String`; the native paths stay flat.

On a real install with a frontend adapter serving a large library, four viewer instances reached
1–1.2 GB each within an hour of ordinary browsing, the Ether process held 28 GB (mostly compressed),
and one call failed with `wasm error: out of bounds memory access` inside `js_std_await`.

## Proposed

Both are small:

```diff
 func (c *Context) NewString(v string) *Value {
 	str := c.NewStringHandle(v)
+	defer str.handle.Free()

 	return c.Call("QJS_NewString", c.Raw(), str.Raw())
 }
```

```diff
 func (v *Value) String() string {
 	result := v.Call("QJS_ToCString", v.Ctx(), v.Raw())
-	defer result.handle.Free()
+	defer freePackedCString(v.context, result)

 	return result.handle.String()
 }
 // and the same in JSONStringify

+// freePackedCString releases a packed C string result: the string JS_ToCString
+// allocated (JS_FreeCString), then the 8-byte pack that points at it.
+func freePackedCString(c *Context, result *Value) {
+	if result == nil || result.handle == nil || result.handle.IsFreed() || result.handle.raw == 0 {
+		return
+	}
+	if addr, _ := c.runtime.mem.UnpackPtr(result.handle.raw); addr != 0 {
+		c.runtime.call("JS_FreeCString", c.Raw(), uint64(addr))
+	}
+	result.handle.Free()
+}
```

`JS_FreeCString` is already exported from `qjs.wasm`. With both changes, the first two rows above stay
flat (3 MB and 4 MB), and a browse workload that grew an instance 250 MB a pass levels off at 236 MB
after three passes. A regression test can call a handler that returns a large `__ether_host` result
in a loop and assert `rt.Mem().Size()` stops growing.

Since this is in `fastschema/qjs` too, it may be worth sending the same fix upstream there.
