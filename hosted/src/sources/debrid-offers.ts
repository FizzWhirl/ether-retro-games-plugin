// When a debrid copy offered under a source-scoped ticket failed to open, so the next ask takes the
// fallback (ADR-0059, ADR-0071).
//
// A source-scoped ticket opens exactly one source, with no failover (`openExactPartSource`,
// `internal/plugins/adapters/kindresolver.go` at the pin), and Ether tells the plugin nothing about an
// open that failed. What it does do is keep a source that opened for 15 minutes
// (`defaultKindCandidateCacheTTL`) and ask the plugin again only when it has none. So being asked for
// the same thing within {@link OFFER_RETRY_MS} of offering the debrid's copy is read as that offer
// having failed, and the debrid is then passed by for {@link OFFER_FAILED_MS}: the fallback
// (archive.org's copy, fetched by a job) answers meanwhile, and once it is held it is served first
// anyway. Only a caller with such a fallback asks here; a copy with none is offered every time.
//
// **Not across a new runtime.** Ether also empties the plugin's cached sources whenever it syncs the
// plugin (install, update, rollback, enable; and at its own start: `InvalidatePlugin` on `OnSync`,
// `kindresolver.go`), and the next call opens a new runtime, which Ether sends `/ether/configure`
// before anything else (`deliverSettings`, `internal/plugins/manager.go`, at the pin). A re-ask after
// that is Ether having forgotten a good source, not one that failed: measured 2026-12-02, a debrid
// copy that opened was passed by for six hours because an install fell four minutes after it. So the
// configure route notes when the runtime opened ({@link noteRuntimeOpened}), and only an ask in the
// same runtime as the offer is read as its failure.

import type { Host } from "../host.ts";
import { noteFailure } from "./health-log.ts";

/** The latest offers, one key. */
export const DEBRID_OFFERS_KEY = "debrid-offers:v1";
/** A second ask this soon after an offer means its open failed: Ether keeps a good one longer. */
export const OFFER_RETRY_MS = 10 * 60 * 1000;
/** How long a failed offer is passed by. A failure may pass, so it lapses. */
export const OFFER_FAILED_MS = 6 * 60 * 60 * 1000;
/** Offers kept, newest first. */
export const OFFERS_KEPT = 40;
/** When Ether last opened this plugin's runtime (`/ether/configure`), as epoch milliseconds. */
export const RUNTIME_OPENED_KEY = "runtime:v1:opened";

/** Note that Ether opened a new runtime for the plugin, which leaves it no cached source. */
export async function noteRuntimeOpened(host: Host, now: number = Date.now()): Promise<void> {
  await host.kv.put(RUNTIME_OPENED_KEY, String(now));
}

async function runtimeOpenedAt(host: Host): Promise<number> {
  try {
    const at = Number((await host.kv.get(RUNTIME_OPENED_KEY)) ?? NaN);
    return Number.isFinite(at) ? at : 0;
  } catch {
    return 0;
  }
}

interface Offer {
  /** When the debrid's copy was last offered. */
  at: number;
  /** When an ask soon after it showed it failed. */
  failed?: number;
}

async function readOffers(host: Host): Promise<Record<string, Offer>> {
  try {
    const parsed = JSON.parse((await host.kv.get(DEBRID_OFFERS_KEY)) ?? "{}") as Record<string, unknown>;
    const out: Record<string, Offer> = {};
    for (const [key, value] of Object.entries(parsed ?? {})) {
      const offer = value as Partial<Offer> | null;
      if (typeof offer?.at === "number") out[key] = { at: offer.at, ...(typeof offer.failed === "number" ? { failed: offer.failed } : {}) };
    }
    return out;
  } catch {
    return {};
  }
}

async function writeOffers(host: Host, offers: Record<string, Offer>): Promise<void> {
  const latest = (offer: Offer): number => Math.max(offer.at, offer.failed ?? 0);
  const kept = Object.entries(offers).sort((a, b) => latest(b[1]) - latest(a[1])).slice(0, OFFERS_KEPT);
  await host.kv.put(DEBRID_OFFERS_KEY, JSON.stringify(Object.fromEntries(kept)));
}

/**
 * Why the debrid's copy is passed by for `key` now, or null to offer it. An ask within
 * {@link OFFER_RETRY_MS} of the last offer, in the runtime that made it, marks that offer failed, here.
 */
export async function debridPassedBy(
  host: Host,
  key: string,
  now: number = Date.now(),
  /** The game asked for, for the health page's note when the offer is found to have failed. */
  about: { platform: string; sample: string; source?: string } = { platform: "", sample: "" },
): Promise<string | null> {
  const offers = await readOffers(host);
  const offer = offers[key];
  if (offer === undefined) return null;
  if (offer.failed !== undefined && now - offer.failed < OFFER_FAILED_MS) {
    return `the debrid's copy failed to open at ${new Date(offer.failed).toISOString()}, so it is passed by until ${new Date(offer.failed + OFFER_FAILED_MS).toISOString()}`;
  }
  if (now - offer.at < OFFER_RETRY_MS && offer.at >= (await runtimeOpenedAt(host))) {
    offers[key] = { ...offer, failed: now };
    await writeOffers(host, offers).catch(() => undefined);
    await noteFailure(host.kv, { platform: about.platform, source: about.source ?? "the debrid", reason: "offer failed to open", sample: about.sample, until: now + OFFER_FAILED_MS }, now);
    return "asked again soon after the debrid's copy was offered, so its open failed and it is passed by";
  }
  return null;
}

/** Note that the debrid's copy was offered for `key` now. */
export async function noteDebridOffered(host: Host, key: string, now: number = Date.now()): Promise<void> {
  const offers = await readOffers(host);
  offers[key] = { at: now };
  await writeOffers(host, offers).catch(() => undefined);
}
