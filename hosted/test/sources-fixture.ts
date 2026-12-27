// Turning provider keys into the settings an operator would actually save.
//
// `settings.schema.json` expresses "which sources are on" as one boolean per source, because a
// list of keys is not a setting anyone can read. Tests are written in the older vocabulary —
// "with minerva on" — so this translates once, in one place, instead of every fixture spelling
// out every `false`.

import type { ProviderToggleSettings } from "../src/plugin.ts";

/** Every source the schema declares, so a test cannot forget one and leave it on. */
const ALL = ["sourceArchiveOrg", "sourceRRoms", "sourceNoPayStation", "sourceTic80", "sourceMinerva"] as const;

const KEY_OF: Record<string, (typeof ALL)[number]> = {
  archive_org: "sourceArchiveOrg",
  rroms: "sourceRRoms",
  nopaystation: "sourceNoPayStation",
  tic80: "sourceTic80",
  minerva: "sourceMinerva",
};

/**
 * A `sources` block with exactly `keys` on.
 *
 * Named keys are on and every other source is off, which is what a test means when it says
 * "resolving with minerva enabled": the provider under test and nothing else competing.
 */
export function sourcesFor(keys: readonly string[]): ProviderToggleSettings {
  const on = new Set(keys.map((key) => {
    const toggle = KEY_OF[key];
    if (toggle === undefined) throw new Error(`no settings toggle for provider ${key}`);
    return toggle;
  }));
  const sources: ProviderToggleSettings = {};
  for (const toggle of ALL) sources[toggle] = on.has(toggle);
  return sources;
}
