// A provider's listing, kept in memory and read again when stale: TIC-80's DAT, PICOwesome's ZIP.

/** How long a listing is kept before it is read again. The carts they list change rarely. */
export const LISTING_TTL_MS = 12 * 60 * 60 * 1000;

export interface ListingCacheOptions {
  /** How long a listing is kept; 0 or less keeps it for the provider's life. */
  ttlMs?: number;
  now?: () => number;
}

export class ListingCache<T> {
  private readonly ttl: number;
  private readonly now: () => number;
  private cached: { at: number; value: T } | null = null;

  constructor(options: ListingCacheOptions = {}) {
    this.ttl = options.ttlMs ?? LISTING_TTL_MS;
    this.now = options.now ?? (() => Date.now());
  }

  /** The listing kept, while it is fresh; else `read`'s, kept from now. A failed read keeps nothing. */
  async get(read: () => Promise<T>): Promise<T> {
    if (this.cached !== null && (this.ttl <= 0 || this.now() - this.cached.at < this.ttl)) return this.cached.value;
    const value = await read();
    this.cached = { at: this.now(), value };
    return value;
  }
}
