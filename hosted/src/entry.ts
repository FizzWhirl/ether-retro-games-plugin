// The entry point Ether's hosted runtime actually loads.
//
// **This is not an ES module, and it must not be bundled as one.** Ether's hosted runtime
// evaluates the entry inside QuickJS and then probes for a *global* `handle`
// (`internal/plugins/wasm/js.go`, `exportProbe`): it accepts `globalThis.handle` or
// `globalThis.__plugin.handle`, and nothing else. A top-level `export` is a syntax error there
// — `load plugin: SyntaxError: unsupported keyword: export` — which is how this file came to
// exist: the bundle was an ESM module, every unit test passed, and the plugin failed to load
// on the only runtime it ships to.
//
// So the build is an IIFE that assigns the global, and `scripts/build.mjs` refuses to emit a
// bundle containing a top-level `export` or missing the global. `plugin.ts` keeps using normal
// imports and exports internally; only this boundary is a script.

import { configure, dispatch, handle, ADAPTER_KEY, PATH_PREFIX } from "./plugin.ts";

// The one function Ether calls. `handle` may return a value or a promise; the runtime awaits.
(globalThis as unknown as { handle: typeof handle }).handle = handle;

// Named the way the probe also accepts, so a future capability (rank_key, cond_match) can be
// added beside it without changing this boundary.
(globalThis as unknown as { __plugin: Record<string, unknown> }).__plugin = {
  handle,
  dispatch,
  configure,
  ADAPTER_KEY,
  PATH_PREFIX,
};
