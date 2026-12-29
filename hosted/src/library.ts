// The plugin's own identity, and the key the host derives its cache from.
//
// `core.PluginLibraryKey(pluginID, kindKey)` builds `pk-<plugin>-<kind>` from the
// slugs of both halves, and the host refuses a cache write whose key is not one of
// this plugin's own kinds. Getting it wrong is a permission error rather than a
// silent mismatch, but it is still a key worth deriving in one place.
//
// The slug rule is Ether's (`internal/core/kinditem.go`, `libraryKeySlug`):
// lowercase, letters and digits kept, every run of anything else collapsed to a
// single dash, and no leading or trailing dash.
//
// The id is a literal rather than an import of `manifest.json` for two reasons:
// the guest is handed JavaScript, not a bundler that inlines JSON, and a wrong id
// should fail a test instead of a runtime. `test/library.test.ts` compares these
// against the manifest, so the pair cannot drift quietly.

/** The plugin id exactly as `manifest.json` declares it. */
declare const __PLUGIN_ID__: string | undefined;
export const PLUGIN_ID: string = typeof __PLUGIN_ID__ === "string" ? __PLUGIN_ID__ : "community.fizzwhirl.retro-games";

/** The media kind this plugin stores: one container level and one playable one. */
export const KIND_KEY = "platform";

/** The playable level's key, which is what an item is. */
export const GAME_LEVEL = "game";

/** Ether's `libraryKeySlug`. */
export function libraryKeySlug(value: string): string {
  let out = "";
  let dash = false;
  for (const char of value.trim().toLowerCase()) {
    if (/[\p{L}\p{N}]/u.test(char)) {
      if (dash && out.length > 0) out += "-";
      dash = false;
      out += char;
    } else {
      dash = true;
    }
  }
  return out;
}

/** Ether's `core.PluginLibraryKey`. */
export function pluginLibraryKey(pluginID: string, kindKey: string): string {
  return `pk-${libraryKeySlug(pluginID)}-${libraryKeySlug(kindKey)}`;
}

/** The cache namespace of the library: everything durable, and everything Ether serves. */
export const LIBRARY_KEY = pluginLibraryKey(PLUGIN_ID, KIND_KEY);

/**
 * The second media kind, declared only for its cache namespace (ADR-0028).
 *
 * It has no `library` block, so Ether creates no library for it and never asks it for items
 * (`KindCatalog.syncPlugin` acts only on kinds with `library.name`), but `cacheWriteCheck` accepts
 * a write to its key like any of this plugin's kinds. Its namespace has its own 2 GiB quota and
 * its own least-recently-opened sweep, so a large temporary written there can evict only other
 * temporaries — never an index blob or a verified ROM in {@link LIBRARY_KEY}.
 *
 * **Nothing Ether serves may live here.** A playable `blobRef` is opened from the *item's library*
 * namespace (`KindResolver.kindstreamDeps`), and a frontend blob descriptor from the namespace its
 * `libraryKey` names, which must be a library (`OpenFrontendBlob`). Reads by ref (`cache.read`,
 * `archive.*`) search every namespace the plugin owns, so a temporary is still readable here.
 */
export const TEMPORARY_KIND_KEY = "scratch";

/** The cache namespace for large temporaries: archives fetched to check, dumps, database ZIPs. */
export const TEMPORARY_KEY = pluginLibraryKey(PLUGIN_ID, TEMPORARY_KIND_KEY);
