// The publish-preparation code as it was before it was made faster: item hashing, cover matching,
// title keys and the LaunchBox lookup.
//
// Kept only as an oracle, like `before-speed.ts`: `test/same-output.test.ts` runs each rewritten
// function and its original here on the same generated inputs and requires the same answer. The
// hash matters most — every stored hash (`published-hashes.ts`) is one, so a different answer would
// make the next publish rewrite every item. Nothing in `src/` imports this. Copied verbatim apart
// from `export`s and the imports, which point at the unchanged helpers.

import { LANGUAGE_TOKENS, REGION_TOKENS, parseQualifiers, titleForms, withoutExtension, type TitleForms } from "../../src/sources/titles.ts";
import { scrub, withoutLanguages } from "../../scripts/box-art.ts";
import type { KindItem } from "../../src/intake/items.ts";

// ---------------------------------------------------------------------------------------------
// items.ts

export function itemHash(item: KindItem, shape: string): string {
  const { index: _position, ...content } = item;
  return cyrb53(`${shape}\n${JSON.stringify(content)}`);
}

export function cyrb53(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507);
  h1 ^= Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507);
  h2 ^= Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** `gameItem`'s region: the majority across the parts. */
export function majorityRegion(parts: ReadonlyArray<{ region: string }>): string | undefined {
  const regions = new Map<string, number>();
  for (const part of parts) {
    if (part.region && part.region.trim().toLowerCase() !== "unknown") {
      const region = part.region.trim();
      regions.set(region, (regions.get(region) ?? 0) + 1);
    }
  }
  return [...regions.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
}

// ---------------------------------------------------------------------------------------------
// titles.ts

const PARENTHETICAL = /\(([^()]*)\)/g;

export function regionsIn(title: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of title.matchAll(PARENTHETICAL)) {
    for (const raw of (match[1] ?? "").split(",")) {
      const token = raw.trim();
      const key = token.toLowerCase();
      if (REGION_TOKENS.has(key) && !seen.has(key)) {
        seen.add(key);
        found.push(token);
      }
    }
  }
  return found;
}

export function languagesIn(title: string): string[] {
  const found: string[] = [];
  const seen = new Set<string>();
  for (const match of title.matchAll(PARENTHETICAL)) {
    const tokens = (match[1] ?? "").split(",").map((raw) => raw.trim());
    if (tokens.length === 0 || !tokens.every((token) => LANGUAGE_TOKENS.has(token))) continue;
    for (const token of tokens) {
      if (!seen.has(token)) {
        seen.add(token);
        found.push(token);
      }
    }
  }
  return found;
}

const ASCII_ONLY = /^[\x00-\x7f]*$/;

function foldUnicode(text: string): string {
  if (ASCII_ONLY.test(text)) return text;
  return text.normalize("NFKD").replace(/\p{M}/gu, "");
}

export function bareTitle(name: string): string {
  name = foldUnicode(name);
  const stem = withoutExtension(name);
  let current = stem.indexOf("[") >= 0 ? stem.replace(/\s*\[[0-9a-f]{6,}\]\s*$/i, "") : stem;
  for (;;) {
    const { base } = parseQualifiers(current);
    if (base === current) break;
    current = base;
  }
  return current.replace(/\s+/g, " ").trim().toLowerCase();
}

export function looseTitle(name: string): string {
  return bareTitle(name).replace(/[^0-9a-z]/g, "");
}

export function tokenTitle(name: string): string[] {
  return bareTitle(name).match(/[0-9a-z]+/g)?.sort() ?? [];
}

// ---------------------------------------------------------------------------------------------
// artwork.ts

const HASH_TAIL = /\s*\[[0-9a-f]{6,}\]\s*$/i;

function regionsOf(name: string): Set<string> {
  const stem = HASH_TAIL.test(name) ? name.replace(HASH_TAIL, "") : withoutExtension(name);
  return new Set(regionsIn(stem).map((token) => token.toLowerCase()));
}

function stemOf(name: string): string {
  return withoutExtension(name.replace(HASH_TAIL, ""));
}

export function quoteLikePython(value: string): string {
  return encodeURIComponent(value).replace(/[!*'()]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

export class Matcher {
  private readonly exact = new Map<string, string>();
  private readonly byBare = new Map<string, string[]>();
  private readonly byLoose = new Map<string, string[]>();
  private readonly byTokens = new Map<string, string[]>();

  constructor(filenames: readonly string[]) {
    for (const filename of filenames) {
      const stem = stemOf(filename);
      if (!this.exact.has(stem.toLowerCase())) this.exact.set(stem.toLowerCase(), filename);
      const plain = withoutLanguages(filename);
      push(this.byBare, bareTitle(plain), filename);
      push(this.byLoose, looseTitle(plain), filename);
      push(this.byTokens, tokenTitle(plain).join(" "), filename);
    }
  }

  match(name: string): string | null {
    const stem = stemOf(name);
    for (const candidate of [stem, scrub(stem)]) {
      const hit = this.exact.get(candidate.toLowerCase());
      if (hit !== undefined) return hit;
    }
    const plain = withoutLanguages(name);
    const bare = this.byBare.get(bareTitle(plain));
    if (bare !== undefined && bare.length > 0) return this.pick(bare, name);
    const loose = this.byLoose.get(looseTitle(plain));
    if (loose !== undefined && loose.length > 0) {
      if (new Set(loose.map((candidate) => bareTitle(withoutLanguages(candidate)))).size > 1) return null;
      return this.pick(loose, name);
    }
    const tokens = this.byTokens.get(tokenTitle(plain).join(" "));
    if (tokens === undefined || tokens.length === 0) return null;
    if (new Set(tokens.map((candidate) => bareTitle(withoutLanguages(candidate)))).size > 1) return null;
    return this.pick(tokens, name);
  }

  private pick(candidates: readonly string[], name: string): string | null {
    if (candidates.length === 1) return candidates[0] ?? null;
    const wanted = regionsOf(name);
    if (wanted.size > 0) {
      for (const candidate of candidates) {
        const regions = regionsOf(candidate);
        for (const region of wanted) {
          if (regions.has(region)) return candidate;
        }
      }
    }
    return [...candidates].sort()[0] ?? null;
  }
}

/** `resolveArtwork`'s choice and region, without the URL and the clock. */
export function resolveFilename(title: string, matcher: Matcher, fileName?: string): { filename: string; region: string } | null {
  const filename = (fileName ? matcher.match(fileName) : null) ?? matcher.match(title);
  if (filename === null) return null;
  const [region = ""] = [...regionsOf(filename)];
  return { filename, region };
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const rows = map.get(key);
  if (rows === undefined) map.set(key, [value]);
  else rows.push(value);
}

// ---------------------------------------------------------------------------------------------
// launchbox.ts

interface Index {
  names: string[];
  bare: Record<string, number>;
  loose: Record<string, number[]>;
  squashed: Record<string, number[]>;
  token: Record<string, number[]>;
}

function own<V>(map: Record<string, V>, key: string): V | undefined {
  return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : undefined;
}

function sameTitle(names: readonly string[], candidates: readonly number[]): number | null {
  const distinct = new Set(candidates.map((position) => names[position]));
  return distinct.size > 1 ? null : candidates[0] ?? null;
}

export function locate(index: Index, name: string): number | null {
  const found = locateForms(index, titleForms(name));
  if (found !== null) return found;
  const dot = name.lastIndexOf(".");
  return dot > 0 && withoutExtension(name) === name ? locateForms(index, titleForms(name.slice(0, dot))) : null;
}

function locateForms(index: Index, forms: TitleForms): number | null {
  const exact = own(index.bare, forms.bare);
  if (exact !== undefined) return exact;
  for (const [tier, key] of [
    [index.loose, forms.loose],
    [index.squashed, forms.squashed],
    [index.token, forms.token],
  ] as const) {
    const candidates = own(tier, key);
    if (candidates !== undefined) return sameTitle(index.names, candidates);
  }
  return null;
}
