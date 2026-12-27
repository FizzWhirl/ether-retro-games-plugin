import { utf8Encode } from "../src/sources/bytes.ts";

/** Bencode, as a `.torrent` is written (BEP 3): dictionary keys sorted. */
export function bencode(value: unknown): Uint8Array {
  const parts: Uint8Array[] = [];
  const text = (s: string) => parts.push(utf8Encode(s));
  const walk = (v: unknown): void => {
    if (typeof v === "number") text(`i${v}e`);
    else if (typeof v === "string") {
      const bytes = utf8Encode(v);
      text(`${bytes.length}:`);
      parts.push(bytes);
    } else if (v instanceof Uint8Array) {
      text(`${v.length}:`);
      parts.push(v);
    } else if (Array.isArray(v)) {
      text("l");
      for (const item of v) walk(item);
      text("e");
    } else {
      text("d");
      for (const key of Object.keys(v as object).sort()) {
        walk(key);
        walk((v as Record<string, unknown>)[key]);
      }
      text("e");
    }
  };
  walk(value);
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
