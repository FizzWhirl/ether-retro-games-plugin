// Request parsing and response shaping: the one place a response leaves the plugin, and the
// rules for which body shape each caller needs. Split out of `plugin.ts` (architecture review, step 4).

import type { Response } from "../http.ts";
import { Query } from "../qs.ts";
import { base64Decode, utf8Decode, utf8Encode } from "../sources/bytes.ts";

export type MaybePromise<T> = T | Promise<T>;

export interface RawRequest {
  method?: string;
  path?: string;
  query?: Record<string, string | string[]>;
  headers?: Record<string, string | string[]>;
  body?: unknown;
  /**
   * The request's exact bytes, base64-encoded — frontend-adapter routes only (ether#645,
   * `docs/upstream/contract.md`). Present for every non-empty adapter body; `body` then also holds
   * the parsed value, but only when the bytes are valid JSON. A multipart or binary upload arrives
   * **only** here.
   */
  bodyBase64?: unknown;
  /** The client's `Content-Type`, sent beside `bodyBase64`. */
  contentType?: unknown;
  /**
   * A body Ether staged on disk instead of sending it, on a route the manifest declares in
   * `uploadPaths` (Ether v0.3.23, ether#856): refs to read and promote, never the bytes.
   */
  upload?: unknown;
}

/** A request body as the routes read it. */
export interface RequestBody {
  /** The text routes parse as JSON; computed on first read. */
  readonly text: string;
  /** The exact bytes: `bodyBase64`, or the text's UTF-8 when the host sent none (an empty body). */
  readonly bytes: Uint8Array;
  /** The client's content type, when known: `contentType`, or the forwarded header. */
  contentType?: string;
}

/**
 * Read a request's body.
 *
 * **When `body` is present it is the text JSON routes parse**: a string is used as is, anything
 * else is re-serialised. Only when `body` is absent — the bytes were not JSON — is the text taken
 * from the bytes, and then lazily, so a 1 MiB save upload is not decoded as UTF-8 for nothing.
 * Without `bodyBase64` (an empty body, or a caller that is not Ether's proxy) the bytes are the
 * text's.
 */
export function requestBody(request: RawRequest, headers: Record<string, string>): RequestBody {
  const sent = typeof request.bodyBase64 === "string" ? base64Decode(request.bodyBase64) : undefined;
  const declared = typeof request.contentType === "string" ? request.contentType.trim() : "";
  const contentType = declared || headers["content-type"] || undefined;
  let text: string | undefined;
  if (request.body !== undefined || sent === undefined) {
    text = typeof request.body === "string" ? request.body : JSON.stringify(request.body ?? {});
  }
  let bytes = sent;
  return {
    get text(): string {
      text ??= utf8Decode(sent ?? new Uint8Array(0));
      return text;
    },
    get bytes(): Uint8Array {
      bytes ??= utf8Encode(text ?? "");
      return bytes;
    },
    ...(contentType === undefined ? {} : { contentType }),
  };
}

/** The adapter key and path prefix declared in `manifest.json`. */
export const ADAPTER_KEY = "romm";
export const PATH_PREFIX = "/romm";

export function headerMap(headers: RawRequest["headers"]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers ?? {})) {
    out[key.toLowerCase()] = Array.isArray(value) ? (value[0] ?? "") : value;
  }
  return out;
}

/**
 * Split a request path into the adapter-relative route and its query, and say whether it came
 * through the RomM adapter.
 *
 * **A path through the adapter is already decoded, and is all path**: Ether hands over Go's
 * `r.URL.Path` with the query beside it (`docs/upstream/contract.md`), so a `%`, `?` or `#` in it is a
 * file name's own. Decoding it again failed every download of a game with a `%` in its name. A path
 * without the prefix is a URL as a client writes it (a test, a local server): split at its `?` and
 * decoded here, so no route decodes anything. Ether's own calls, under `/ether/`, are left as they are.
 *
 * **`viaAdapter` is who may be asking.** Ether's adapter proxy relays every sub-path under the
 * adapter's prefix with a viewer's headers (`pluginPath`, docs/upstream/contract.md), so a request
 * carrying the prefix is a client's and may only reach RomM's routes; Ether's own calls never
 * carry it.
 */
export function splitPath(rawPath: string): { route: string; query: Query; viaAdapter: boolean } {
  const prefix = `/ether/v1/frontend/${ADAPTER_KEY}`;
  if (rawPath === prefix || rawPath.startsWith(`${prefix}/`)) {
    return { route: rawPath.slice(prefix.length) || "/", query: new Query(""), viaAdapter: true };
  }
  const question = rawPath.indexOf("?");
  const pathOnly = question >= 0 ? rawPath.slice(0, question) : rawPath;
  const attached = question >= 0 ? rawPath.slice(question + 1) : "";
  const route = pathOnly.startsWith("/") ? pathOnly : `/${pathOnly}`;
  return { route: route.startsWith("/ether/") ? route : decoded(route), query: new Query(attached), viaAdapter: false };
}

/** A URL's path as Go reads it into `URL.Path`, or as it stands when it is not valid encoding. */
export function decoded(path: string): string {
  try {
    return decodeURIComponent(path);
  } catch {
    return path;
  }
}

export function mergeQuery(raw: RawRequest["query"], fromPath: Query): Query {
  const merged = new Query(fromPath.entries());
  for (const [key, value] of Object.entries(raw ?? {})) {
    if (merged.has(key)) continue;
    // A repeated key arrives as an array of every value (hosted adapters, Ether after v0.3.20).
    if (Array.isArray(value)) {
      for (const each of value) if (each !== undefined && each !== null) merged.append(key, String(each));
    } else if (value !== undefined && value !== null) {
      merged.set(key, String(value));
    }
  }
  return merged;
}

/**
 * Hand Ether an **object** body for its own routes, and a string for the adapter's.
 *
 * A hosted plugin's `body` field is a JSON string — that is the shape `wasm.Response.Body` expects
 * ("usually a JSON string") and what every RomM route needs, because Grout reads text. But three
 * of Ether's own consumers parse the body directly and do **not** unwrap a string:
 *
 * | Consumer | Failure message |
 * | --- | --- |
 * | `Manager.handleView` | `502 invalid_view` |
 * | `saveActionProposal` | `invalid plugin action result` |
 * | the action-job runner | `invalid job response: cannot unmarshal string into Go value of type struct` |
 *
 * Each was met separately on a real install, one at a time, because the conformance kit is lenient
 * (`unwrapResponseBytes`) and no local test had a Go consumer in front of it. So the rule lives
 * here: anything under `/ether/` is parsed by Ether, so its body is an object; anything else is
 * text for a client. A body that is not JSON is left exactly as it is.
 */
export function forEther(route: string, response: Response): Response {
  // **Only the routes Ether parses.** A blanket `/ether/` rule was tried and it broke every route
  // whose body Ether forwards rather than reads — health, sync, maintain — because those consumers
  // accept the string form. (The setup tests and `/ether/configure` do not: they answer with
  // `etherJson`, measured live.) Naming the prefixes is what keeps the exception as
  // small as the problem.
  if (!PARSED_BY_ETHER.some((prefix) => route.startsWith(prefix))) return response;
  if (typeof response.body !== "string") return response;
  // An object **or an array**: `/api/platforms` answers a top-level array, and a rule that only
  // recognised `{` left it double-encoded. Measured with Grout's own client: the adapter served
  // `"[{\"id\":…}]"` and the client failed to decode into `[]Platform`.
  const first = response.body.trimStart()[0];
  if (first !== "{" && first !== "[") return response;
  try {
    const parsed = JSON.parse(response.body) as object;
    return { ...response, body: parsed as unknown as string };
  } catch {
    // Not JSON after all: hand it over untouched rather than guessing. A binary body (a save
    // download) must stay bytes.
    return response;
  }
}

/**
 * A response that serves host-side bytes carries **no** `body` key.
 *
 * Ether's `writeBlob` refuses `502 invalid blob response` unless `len(resp.Body) == 0`, and the
 * empty string is two bytes of JSON — so a blob response built as `{status: 200, body: "", blob}`
 * was rejected every time, with the honest-looking detail that the file "was not served". It cost
 * a live BIOS serve to find, because the plugin's own tests only ever checked the blob field.
 *
 * Stripped here rather than at each caller because this is the single place a response leaves the
 * plugin, so the rule holds for every route whether or not its author knew it.
 */
export function withoutBodyWhenBlob(response: Response): Response {
  if (response.blob === undefined) return response;
  const { body: _body, ...rest } = response;
  return rest as Response;
}

/**
 * The routes whose response body Ether **writes verbatim**, so it must already be the JSON value a
 * client decodes rather than a JSON string containing one.
 *
 * Measured, one failure at a time, on a real install: `handleView` parses a page into `{spec,data}`,
 * `saveActionProposal` unmarshals an action into a map, and the action-job runner unmarshals a job
 * into a struct. None of them unwraps a JSON string.
 *
 * **`/ether/test` is the fourth, and the console's Test button found it.** `Manager.Test`
 * unmarshals the plugin's body straight into `TestResult`, so a string body failed with
 * "test answer … was not understood" and the button reported "Something went wrong" for a route
 * that was answering 200 with the right object inside a string.
 *
 * **`/api/` is the frontend adapter surface**, and it was the last of these to be found — by
 * driving Grout's own `romm.Client` at the mounted adapter instead of curling it. The proxy does
 * `w.Write(resp.Body)`, so a string body reaches the client as `"{…}"` and fails to decode into a
 * Go struct: `json: cannot unmarshal string into Go value of type romm.HeartbeatResponse`. No local
 * test had a real client in front of the wire, so nothing caught it.
 *
 * **`/ether/schedule/` is the sixth, found on the first live v0.3.15 install.** Since v0.3.15 a
 * scheduled call's reply is read for `{job}` (`runScheduledCall` → `startResolverJob`), which
 * unmarshals it into a struct. The schedule answered `{"job":"/ether/job/maintain"}` inside a
 * string, Ether found no `job`, started nothing and logged nothing, and the catalogue never built.
 */
const PARSED_BY_ETHER = ["/ether/view/", "/ether/action/", "/ether/job/", "/ether/schedule/", "/ether/test", "/api/"] as const;
