// Streaming text readers for the two DAT dialects.
//
// A hosted plugin has 32 MiB of memory and 10 MiB per fetch, and a platform's
// DAT is 1-4 MiB of text. Reading one into a string and splitting it is already
// a copy in UTF-16, and the packed tables are built alongside: that combination
// is how a "3 MiB file" turns into an out-of-memory fault.
//
// So both readers are **push-based**: chunks arrive, events come out, and the
// internal buffer only ever holds the part of a tag or token that has not been
// completed yet. A caller can therefore feed a DAT fetched in 4 MiB pieces and
// never materialise the whole document.
//
// Neither reader is a general XML or clrmamepro implementation. They handle what
// No-Intro, Redump, MAME and Hasheous actually publish, and they refuse what
// they do not understand rather than guessing: a document that parses to zero
// records is indistinguishable from an empty platform, which is the failure this
// project already fixed once on the Python side.

export type TextChunks = string | Iterable<string> | AsyncIterable<string>;

export interface XmlStart {
  kind: "start";
  name: string;
  attrs: Record<string, string>;
  selfClosing: boolean;
}

export interface XmlEnd {
  kind: "end";
  name: string;
}

export interface XmlText {
  kind: "text";
  text: string;
}

export type XmlEvent = XmlStart | XmlEnd | XmlText;

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

/** Decode the five XML entities and numeric references, once each, leaving anything else as it is. */
export function decodeEntities(text: string): string {
  if (!text.includes("&")) return text;
  return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, body: string) => {
    if (body.startsWith("#")) {
      const hex = body[1] === "x" || body[1] === "X";
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10);
      return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return ENTITIES[body.toLowerCase()] ?? whole;
  });
}

const ATTR_RE = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/g;

function parseAttrs(body: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  // `exec` in a loop rather than `matchAll`: the same matches without an iterator and a regex
  // clone per tag. A match always has a name and an `=`, so it always advances.
  ATTR_RE.lastIndex = 0;
  for (let match = ATTR_RE.exec(body); match !== null; match = ATTR_RE.exec(body)) {
    const name = (match[1] ?? "").toLowerCase();
    if (!name) continue;
    // Only the first value for a duplicated attribute: XML forbids the repeat,
    // and picking the last would make the outcome depend on ordering.
    if (name in attrs) continue;
    attrs[name] = decodeEntities(match[2] ?? match[3] ?? match[4] ?? "");
  }
  return attrs;
}

/**
 * A push-based XML scanner: feed chunks, receive start/end/text events.
 *
 * Comments, processing instructions and the DOCTYPE are skipped. A real softlist
 * opens with a licence comment that can run to kilobytes, so a naive "find the
 * next '<'" reader stalls there; this one consumes them whole.
 */
export class XmlScanner {
  private buffer = "";
  private readonly onEvent: (event: XmlEvent) => void;

  constructor(onEvent: (event: XmlEvent) => void) {
    this.onEvent = onEvent;
  }

  push(chunk: string): void {
    this.buffer += chunk;
    this.drain(false);
  }

  finish(): void {
    this.drain(true);
    if (this.buffer.trim()) {
      throw new Error(`unparsed XML left over: ${JSON.stringify(this.buffer.slice(0, 60))}`);
    }
    this.buffer = "";
  }

  private drain(final: boolean): void {
    // **By offset, never by copying what is left.** Each tag used to be handed on as
    // `buffer.slice(lt)` — the whole rest of the chunk — and a QuickJS `slice` is a copy, so a 1 MiB
    // chunk cost a megabyte copied per tag: quadratic, and a 3.7 MiB softlist (`nes.xml`) spent
    // about a minute in it under the bench harness, which is half an hour in the guest. The buffer is
    // now cut once, when markup is left incomplete at the end of a chunk.
    let start = 0;
    for (;;) {
      const lt = this.buffer.indexOf("<", start);
      if (lt < 0) {
        const text = this.buffer.slice(start);
        // Text can be emitted immediately: nothing after it can retroactively
        // join it, because markup begins with '<' and a chunk boundary cannot
        // sit inside that character.
        if (text) this.onEvent({ kind: "text", text: decodeEntities(text) });
        this.buffer = "";
        return;
      }
      if (lt > start) {
        this.onEvent({ kind: "text", text: decodeEntities(this.buffer.slice(start, lt)) });
      }

      const consumed = this.consumeMarkup(lt, final);
      if (consumed === 0) {
        // Incomplete markup: keep from '<' and wait for the next chunk.
        this.buffer = this.buffer.slice(lt);
        return;
      }
      start = lt + consumed;
    }
  }

  /** Where `needle` next occurs at or after `from`, counted from `at`; -1 when it does not. */
  private find(needle: string, at: number, from = at): number {
    const found = this.buffer.indexOf(needle, from);
    return found < 0 ? -1 : found - at;
  }

  /** Consume one markup construct starting at `buffer[at]`; 0 means "need more". */
  private consumeMarkup(at: number, final: boolean): number {
    const text = this.buffer;
    if (text.startsWith("<!--", at)) {
      const end = this.find("-->", at);
      if (end < 0) return this.needMore(final, "unterminated comment");
      return end + 3;
    }
    if (text.startsWith("<?", at)) {
      const end = this.find("?>", at);
      if (end < 0) return this.needMore(final, "unterminated processing instruction");
      return end + 2;
    }
    if (text.startsWith("<!", at)) {
      // DOCTYPE, including an internal subset. DATs that carry one are rare, but
      // a real softlist declares a SYSTEM DTD, so this must not swallow the file.
      const bracket = this.find("[", at);
      const gt = this.find(">", at);
      if (bracket >= 0 && (gt < 0 || bracket < gt)) {
        const close = this.find("]", at);
        if (close < 0) return this.needMore(final, "unterminated DOCTYPE subset");
        const after = this.find(">", at, at + close);
        if (after < 0) return this.needMore(final, "unterminated DOCTYPE");
        return after + 1;
      }
      if (gt < 0) return this.needMore(final, "unterminated declaration");
      return gt + 1;
    }

    const gt = findTagEnd(text, at);
    if (gt < 0) return this.needMore(final, "unterminated tag");
    const inner = text.slice(at + 1, at + gt);

    if (inner.startsWith("/")) {
      const name = localName(inner.slice(1));
      this.onEvent({ kind: "end", name });
      return gt + 1;
    }

    const selfClosing = inner.endsWith("/");
    const body = selfClosing ? inner.slice(0, -1) : inner;
    const nameMatch = /^([^\s/>]+)/.exec(body);
    if (!nameMatch) return this.needMore(final, "tag without a name");
    const rawName = nameMatch[1] ?? "";
    const name = localName(rawName);
    this.onEvent({
      kind: "start",
      name,
      attrs: parseAttrs(body.slice(rawName.length)),
      selfClosing,
    });
    return gt + 1;
  }

  private needMore(final: boolean, reason: string): number {
    if (final) throw new Error(`malformed XML: ${reason}`);
    return 0;
  }
}

/** Tag name without its namespace prefix, lower-cased. */
function localName(raw: string): string {
  const trimmed = raw.trim().toLowerCase();
  const colon = trimmed.lastIndexOf(":");
  return colon >= 0 ? trimmed.slice(colon + 1) : trimmed;
}

/**
 * The index of the `>` that closes a tag, skipping quoted attribute values.
 *
 * A bare `indexOf(">")` breaks on `name="A &gt; B"`, which No-Intro does publish.
 */
function findTagEnd(text: string, at = 0): number {
  // One sticky regex rather than a loop over characters: runs of anything but a quote or `>`, and
  // whole quoted values, then the `>`. It stops at the same `>` the loop did — the first outside
  // quotes — and fails, as the loop returned -1, when a quote or the tag is still open.
  TAG_END.lastIndex = at;
  const match = TAG_END.exec(text);
  return match === null ? -1 : TAG_END.lastIndex - 1 - at;
}

const TAG_END = /[^"'>]*(?:(?:"[^"]*"|'[^']*')[^"'>]*)*>/y;

export type CpToken =
  | { kind: "word"; value: string }
  | { kind: "open" }
  | { kind: "close" };

/**
 * A push-based tokeniser for the clrmamepro dialect.
 *
 * `key value`, `key ( ... )`, and quoted values. The quote handling is not
 * cosmetic: real DATs publish `name "Tetris (World) (Rev 1).gb"`, and a reader
 * that splits on whitespace truncates every title containing a space.
 */
export class CpTokenizer {
  private buffer = "";
  private readonly onToken: (token: CpToken) => void;

  constructor(onToken: (token: CpToken) => void) {
    this.onToken = onToken;
  }

  push(chunk: string): void {
    this.buffer += chunk;
    this.drain();
  }

  finish(): void {
    this.drain();
    if (this.buffer.trim()) {
      throw new Error(`unparsed clrmamepro text left over: ${JSON.stringify(this.buffer.slice(0, 60))}`);
    }
    this.buffer = "";
  }

  private drain(): void {
    let i = 0;
    while (i < this.buffer.length) {
      const char = this.buffer[i] ?? "";
      if (char === " " || char === "\t" || char === "\r" || char === "\n" || char === "\f") {
        i += 1;
        continue;
      }
      if (char === "(") {
        this.onToken({ kind: "open" });
        i += 1;
        continue;
      }
      if (char === ")") {
        this.onToken({ kind: "close" });
        i += 1;
        continue;
      }
      if (char === '"') {
        const end = this.buffer.indexOf('"', i + 1);
        if (end < 0) break; // quoted value spans a chunk boundary
        this.onToken({ kind: "word", value: this.buffer.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
      // An unquoted word runs to whitespace or a parenthesis.
      let end = i;
      while (end < this.buffer.length && !" \t\r\n\f()".includes(this.buffer[end] ?? "")) {
        end += 1;
      }
      const value = this.buffer.slice(i, end);
      // A word that reaches the end of the buffer may continue in the next
      // chunk, so only emit it once a delimiter has been seen.
      if (end === this.buffer.length) {
        this.buffer = this.buffer.slice(i);
        return;
      }
      this.onToken({ kind: "word", value });
      i = end;
    }
    this.buffer = this.buffer.slice(i);
  }
}

export async function* toChunks(
  input: TextChunks,
  size = 1 << 20,
): AsyncGenerator<string> {
  if (typeof input === "string") {
    for (let i = 0; i < input.length; i += size) yield input.slice(i, i + size);
    return;
  }
  for await (const chunk of input) yield chunk;
}
