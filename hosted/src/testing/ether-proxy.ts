// What Ether's adapter proxy does in front of the plugin, for the local servers that run real clients
// against it (`scripts/serve-fixture.ts`, `src/dev-server.ts`). Read at the pin in
// `internal/plugins/frontendadapter/proxy.go` (`proxyHandler`, `relayPairing`); see
// `docs/upstream/contract.md`, "Device pairing on a token adapter".
//
// - A request with a token Ether minted reaches the plugin with that token's viewer.
// - A POST with no `Authorization` header to a declared pairing path is relayed under `/.pairing`,
//   with no viewer.
// - A GET with no `Authorization` header to a declared public path is relayed under `/.public`, with
//   no viewer (v0.4.1-beta.1, ether#1387).
// - Anything else is 401, before the plugin.
// - The path arrives decoded, with the query beside it ({@link adapterRequest}).
//
// No person is in the loop here, so the servers set their `PairingDouble` to approve every request
// and accept any code.

import { PAIRING_PATHS, PAIRING_PREFIX, PUBLIC_PATHS, PUBLIC_PREFIX } from "../romm/pairing.ts";
import type { PairingDouble } from "./pairing.ts";
import { decoded } from "../routes/envelope.ts";

const ADAPTER_PATH = "/ether/v1/frontend/romm";

/** A client's URL under the adapter as Ether passes it on: Go's decoded `URL.Path`, and every query value. */
export function adapterRequest(url: string): { path: string; query: Record<string, string[]> } {
  const question = url.indexOf("?");
  const query: Record<string, string[]> = {};
  if (question >= 0) for (const [key, value] of new URLSearchParams(url.slice(question + 1))) (query[key] ??= []).push(value);
  return { path: ADAPTER_PATH + decoded(question < 0 ? url : url.slice(0, question)), query };
}

/** The plugin path, query and headers for a client request, or a refusal Ether would answer. */
export function throughEther(
  pairing: PairingDouble,
  request: { method: string; subpath: string; headers: Record<string, string | string[] | undefined> },
): { refused: false; path: string; query: Record<string, string[]>; headers: Record<string, string> } | { refused: true; status: 401 } {
  const headers: Record<string, string> = {};
  let authorization = "";
  for (const [name, value] of Object.entries(request.headers)) {
    const text = Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
    if (/^authorization$/i.test(name)) authorization = text;
    else if (!/^(cookie|x-ether-)/i.test(name)) headers[name] = text;
  }
  const route = request.subpath.split("?")[0]!;
  if (authorization === "") {
    if (request.method.toUpperCase() === "POST" && (PAIRING_PATHS as readonly string[]).includes(route)) {
      return { refused: false, ...adapterRequest(`${PAIRING_PREFIX}${request.subpath}`), headers };
    }
    if (request.method.toUpperCase() === "GET" && (PUBLIC_PATHS as readonly string[]).includes(route)) {
      return { refused: false, ...adapterRequest(`${PUBLIC_PREFIX}${request.subpath}`), headers };
    }
    return { refused: true, status: 401 };
  }
  const viewer = pairing.tokens.get(tokenOf(authorization));
  if (viewer === undefined) return { refused: true, status: 401 };
  return {
    refused: false,
    ...adapterRequest(request.subpath),
    headers: { ...headers, "X-Ether-Viewer": String(viewer), "X-Ether-Viewer-Name": `viewer ${viewer}` },
  };
}

/** The token in a `Bearer` header, or a Basic password (`authenticateToken`, `auth.go`). */
function tokenOf(authorization: string): string {
  const [scheme, value = ""] = authorization.trim().split(/\s+/, 2);
  if (/^bearer$/i.test(scheme ?? "")) return value;
  if (/^basic$/i.test(scheme ?? "")) {
    const decoded = Buffer.from(value, "base64").toString("utf8");
    return decoded.slice(decoded.indexOf(":") + 1);
  }
  return "";
}
