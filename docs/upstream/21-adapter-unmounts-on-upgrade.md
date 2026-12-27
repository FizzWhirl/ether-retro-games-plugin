> Filed: [542](https://github.com/braedonsaunders/ether/issues/542) against v0.3.13 branch `w0313/plugin-pending-hash`.

---
labels: bug
---

**Upgrading a plugin leaves its frontend adapter unmounted until Ether restarts.** The config
still says `enabled: true`, the plugin reports healthy, and every request under the adapter's
`pathPrefix` answers `404 page not found` — Ether's own mux 404, not the plugin's.

## Reproduced

On a mounted `none_lan` adapter (which v0.3.13 now supports):

| Step | `GET /romm/api/heartbeat` |
| --- | --- |
| Fresh start, one plugin version | **200** |
| Install a new version of the same plugin | **404 page not found** |
| Restart Ether, no other change | **200** |

Nothing in the log names the adapter; there is no `unmount` or mount-failure line. The frontend
config is unchanged across the upgrade:

```json
"plugin:community.fizzwhirl.ether-romm:romm": {
  "enabled": true,
  "settings": { "viewerId": 1 }
}
```

So the descriptor and settings are both intact, and only the mounted listener is gone.

## Why it matters more than it looks

An upgrade is the normal way a plugin is updated — every version bump, every `autoUpdate`.
Silently losing the adapter for the rest of the process lifetime means a plugin can look
completely broken (`404` on every route) while being entirely healthy, and the only signal is a
customary "try restarting".

It is also easy to misdiagnose. A 404 that says `404 page not found` (Go's `http.NotFound`)
looks like a wrong URL, so the first instinct is to check the client's base path — which is
correct.

## Suggested fix

Re-mount the adapter as part of the same path that republishes the plugin. The upgrade sequence
already reloads the manifest and grants; the adapter is a listener, so it needs the same
treatment the initial install gives it. If a remount cannot be atomic, unmount first and
re-mount after, and log either outcome — a missing mount with no log line is the part that made
this expensive to find.

## Workaround at the moment

Restarting Ether. Nothing plugin-side can trigger it.

## Additional evidence, 2026-11-16

Reproduced a second time on a scripted upgrade, `0.34.1` → `0.35.0`, same build:

| Step | `GET /romm/api/heartbeat` |
| --- | --- |
| Before the install | **200** |
| `POST /ether/api/plugins/install` answers `201` | **404 page not found** |
| Restart Ether | **200** |

**The frontend toggle is not a workaround either.** `PUT /ether/api/frontends/<id>/enabled`
with `{"enabled":false}` and then `{"enabled":true}` both answer `200`, and the adapter is still
unmounted afterwards:

```
/ether/api/frontends -> mounted: false, addresses: null
```

That narrows the fix usefully: whatever re-mounts a listener is on the install path and not on
the enable path, so disabling and re-enabling a frontend — the obvious thing for an operator to
try — silently does nothing. It also means the install path is the only place worth patching.

One caution about `mounted`. It is a *listener* fact, so it is the only field that tells the
truth here: `enabled` stays `true` and the plugin reports `health: "ok"` throughout, because the
plugin is fine. A console that shows "On" beside an adapter that 404s is the misdiagnosis this
issue is about.
