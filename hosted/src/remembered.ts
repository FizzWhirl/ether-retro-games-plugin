/**
 * What was worked out from a stored text, kept while the store still holds that exact text.
 *
 * **For a record a request reads for every game it answers**: the read is one host call and comparing the
 * text a native string compare, where parsing it again was most of the cost. The text is the key, so a
 * value rewritten by any instance is worked out afresh on the next read, and there is nothing to expire.
 * One value a name, so it grows with the records there are and never with how often they change.
 * **The answer is shared**: a caller must not change it.
 */
export class RememberedParse<T> {
  private readonly held = new Map<string, { raw: string; value: T }>();
  private readonly parse: (raw: string) => T;

  constructor(parse: (raw: string) => T) {
    this.parse = parse;
  }

  of(name: string, raw: string): T {
    const held = this.held.get(name);
    if (held !== undefined && held.raw === raw) return held.value;
    const value = this.parse(raw);
    this.held.set(name, { raw, value });
    return value;
  }
}

/**
 * Values kept by a name that says exactly what they are (a blob's ref, a span of one), up to `budget` of
 * their sizes together: the one used longest ago goes first. The newest is kept whatever its size.
 */
export class RememberedUpTo<T> {
  private readonly held = new Map<string, { value: T; size: number }>();
  private readonly budget: number;
  private total = 0;

  constructor(budget: number) {
    this.budget = budget;
  }

  get(name: string): T | undefined {
    const held = this.held.get(name);
    if (held === undefined) return undefined;
    this.held.delete(name);
    this.held.set(name, held);
    return held.value;
  }

  set(name: string, value: T, size: number): void {
    this.total += size - (this.held.get(name)?.size ?? 0);
    this.held.delete(name);
    this.held.set(name, { value, size });
    for (const [oldest, held] of this.held) {
      if (this.total <= this.budget || oldest === name) break;
      this.held.delete(oldest);
      this.total -= held.size;
    }
  }

  clear(): void {
    this.held.clear();
    this.total = 0;
  }
}

/**
 * `read`, keeping its answers for the last few names asked. For a plain function of a string asked the same
 * thing several times in a row, as ranking one game asks its title's languages; the answers are shared, so
 * a caller must not change one.
 */
export function lately<T>(read: (name: string) => T, keep = 4): (name: string) => T {
  const names: string[] = [];
  const values: T[] = [];
  let next = 0;
  return (name) => {
    const at = names.indexOf(name);
    if (at >= 0) return values[at]!;
    const value = read(name);
    names[next] = name;
    values[next] = value;
    next = (next + 1) % keep;
    return value;
  };
}

/** As {@link lately} for some hundred names: a platform's games are each looked for by several rules, which read the same names. */
export function latelyMany<T>(read: (name: string) => T, keep = 400): (name: string) => T {
  const held = new Map<string, T>();
  return (name) => {
    const known = held.get(name);
    if (known !== undefined) return known;
    const value = read(name);
    if (held.size >= keep) held.clear();
    held.set(name, value);
    return value;
  };
}
