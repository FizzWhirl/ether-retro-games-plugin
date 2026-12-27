// A metadata integration's status card (ADR-0079): the plugin's own KV key `integration.<key>.status`,
// JSON of at most 1 KiB, `{lastSync, health}`, which Ether reads for the badge on Settings ›
// Integrations (`contentIntegrationStatus`). Apart from `integrations.ts` so the sources that write it
// (`igdb.ts`) need not import the switches.

/** The manifest's integration keys. */
export const LAUNCHBOX_INTEGRATION = "launchbox";
export const ART_INTEGRATION = "libretro-art";
export const IGDB_INTEGRATION = "igdb";
export const RA_INTEGRATION = "retroachievements";

/** The KV key Ether reads a card's status from. */
export function statusKey(key: string): string {
  return `integration.${key}.status`;
}

export interface IntegrationStatus {
  health: "ok" | "error" | "loading";
  /** Epoch milliseconds; Ether ignores a time in the future. */
  lastSync?: number;
}

/** Write a card's status, or clear it with null (the badge then reads On or Off). */
export async function writeStatus(
  kv: { put(key: string, value: string): unknown; delete(key: string): unknown },
  key: string,
  status: IntegrationStatus | null,
): Promise<void> {
  try {
    if (status === null) {
      await kv.delete(statusKey(key));
      return;
    }
    const body: Record<string, unknown> = { health: status.health };
    if (status.lastSync !== undefined && Number.isFinite(status.lastSync)) body.lastSync = new Date(status.lastSync).toISOString();
    await kv.put(statusKey(key), JSON.stringify(body));
  } catch {
    // A badge is not worth failing the work it reports on.
  }
}
