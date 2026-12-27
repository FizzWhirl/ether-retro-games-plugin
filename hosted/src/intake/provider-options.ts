// Which sources the owner has enabled, as the provider registry takes them.

import type { Host } from "../host.ts";
import { enabledSources } from "../settings.ts";

export async function providerOptions(host: Host): Promise<{
  enabled?: string[];
  settings: Record<string, unknown>;
}> {
  if (host.settings === undefined) return { settings: {} };
  let all: Record<string, unknown>;
  try {
    const raw: unknown = await host.settings.get();
    // A host may answer `undefined` for "nothing configured", which is not an error.
    all = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  } catch {
    return { settings: {} };
  }
  // Reading the toggles lives in `settings.ts`, which knows both the flat keys the schema declares
  // today and the nested ones it used to declare — see that file for why the shape changed.
  return { enabled: enabledSources(all), settings: {} };
}
