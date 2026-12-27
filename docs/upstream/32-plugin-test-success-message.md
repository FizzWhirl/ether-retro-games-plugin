---
labels: bug
---

> Filed: [#575](https://github.com/braedonsaunders/ether/issues/575) against v0.3.14.

**The console throws away the message a passing plugin Test returned, so any guidance
a plugin attaches to success is invisible.**

`Manager.Test` returns `TestResult{OK, Message}` and the API sends it:

```go
// internal/plugins/install.go
type TestResult struct {
        OK      bool   `json:"ok"`
        Message string `json:"message"`
}
...
writeJSON(w, http.StatusOK, out)   // internal/plugins/http.go, handleTest
```

The plugin drawer discards it whenever the test passed:

```tsx
// web/src/pages/plugins/drawer/PluginSetup.tsx
setTest(
  res.ok
    ? { status: "ok", durationMs: Date.now() - started }
    : { status: "fail", message: res.message || t("Test failed") },
);
```

So a failure explains itself and a success says only "OK · 8 ms".

## Why it matters

A passing test is exactly where a plugin wants to say what its state *means*. Ours
answers, on a fresh install with no archive.org account configured:

> "No account, which is fine: every download is anonymous, works, and is
> rate-limited. Add an email and password to lift the limit."

That is the whole answer to "is the login working?", and it never reaches the
operator — the drawer shows `OK · 8 ms`, which reads as "the account is fine" to
someone who has not added one. The same shape affects any plugin whose test can pass
with a caveat: no credentials, a degraded upstream, a partial catalogue.

The alternative today is to fail the test in order to be heard, which is worse: it
marks the plugin unhealthy for a state that is supported and works.

## Proposed

Render `message` alongside the success result, in the same place the failure message
appears. One line in `PluginSetup.tsx`:

```tsx
res.ok
  ? { status: "ok", durationMs: Date.now() - started, message: res.message }
  : { status: "fail", message: res.message || t("Test failed") },
```

and show it under the OK chip when non-empty. A one-line UI change against an API
that already carries the field.
