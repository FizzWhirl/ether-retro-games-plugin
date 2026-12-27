// RomM's sign-in routes, carried by Ether's pairing (v0.4.0, ether#1371), and the heartbeat a client
// asks before it has signed in (v0.4.1-beta.1, ether#1387).
//
// Ether relays an uncredentialed GET to a path the manifest lists in `publicPaths` under `/.public`,
// with no viewer, and refuses **every** host call it makes, so a public answer is built from
// constants alone.
//
// Ether relays an uncredentialed POST to a path the manifest lists in `pairingPaths` under
// `/.pairing`, with no viewer, and lets the request make **one** host call, which must be a pairing
// call (`docs/upstream/contract.md`, "Device pairing on a token adapter"). So each route here makes
// exactly one call and nothing else: no KV, no log. The token a client is handed is Ether's own, a
// grant for the viewer who approved, revocable on Connect apps.

import { error, json, type Response } from "../http.ts";
import { deviceCode, pairedDeviceId, readDeviceCode, type PairingDescription } from "../intake/pairing.ts";
import { heartbeat, type Context } from "./routes.ts";
import { text } from "../text.ts";

/** Where Ether relays a pairing path: the declared subpath under this prefix. */
export const PAIRING_PREFIX = "/.pairing";

/** Where Ether relays a public path: the declared subpath under this prefix. */
export const PUBLIC_PREFIX = "/.public";

/**
 * The subpaths the manifest declares as `publicPaths`. Grout asks the heartbeat with no token at every
 * launch and on its sign-in screen, Argosy at every connect and before pairing
 * (`docs/client-landscape.md`); neither asks anything else unsigned.
 */
export const PUBLIC_PATHS = ["/api/heartbeat"] as const;

/**
 * The length of a one-time code made on Connect apps (`pairingCodeLength`): Argosy's code field takes
 * exactly this many characters (`PairingCodeInput.kt`, RomM's own length); Grout's takes any.
 */
export const PAIRING_CODE_LENGTH = 8;

/** The subpaths the manifest declares as `pairingPaths`, each answered here. */
export const PAIRING_PATHS = ["/api/auth/device/init", "/api/auth/device/token", "/api/client-tokens/exchange"] as const;

/** The scopes a paired token is reported to carry: everything Grout's save sync checks for. */
const SCOPES = [
  "me.read",
  "platforms.read",
  "roms.read",
  "collections.read",
  "firmware.read",
  "assets.read",
  "assets.write",
  "devices.read",
  "devices.write",
];

/**
 * Where a person approves the code: Ether's own account page, `/ether/me` ("Approve a TV"), which
 * lists the adapter's pending requests (`web/src/pages/me/ConnectApps.tsx`). Grout joins this to the
 * server address it was given (`<origin>/romm`), and Argosy to the same with a `/`, so the path climbs
 * out of the adapter's prefix; a browser resolves the `..`.
 */
const APPROVE_PATH = "/../ether/me";

/** How often a client polls, in seconds: Grout's own default, and well inside Ether's anonymous rate limit. */
const POLL_SECONDS = 5;

/** The public route for a request: the heartbeat, with no host call. `undefined` when the path is not one. */
export function publicRoute(route: string, method: string): Response | undefined {
  if (route === `${PUBLIC_PREFIX}/api/heartbeat` && method === "GET") return heartbeat();
  return undefined;
}

/** The pairing route for a request, or `undefined` when the path is not one. */
export async function pairingRoute(ctx: Context, route: string, method: string): Promise<Response | undefined> {
  if (!route.startsWith(`${PAIRING_PREFIX}/`) || method !== "POST") return undefined;
  const path = route.slice(PAIRING_PREFIX.length);
  if (path === "/api/auth/device/init") return await deviceInit(ctx);
  if (path === "/api/auth/device/token") return await deviceToken(ctx);
  if (path === "/api/client-tokens/exchange") return await exchange(ctx);
  return undefined;
}

/**
 * `POST /api/auth/device/init`: RomM 5's device flow, opened as an Ether Quick Connect request.
 *
 * Grout reads the reported version, sees 5.x, and offers this as its default sign-in; Argosy does
 * the same. The code shown is Ether's, approved by a signed-in person on Connect apps.
 */
async function deviceInit(ctx: Context): Promise<Response> {
  const body = jsonObject(ctx.body);
  const device: PairingDescription = {
    name: text(body.name),
    platform: text(body.platform),
    client: text(body.client),
    version: text(body.client_version),
  };
  // Ether needs an id of 1 to 256 characters. Grout and Argosy each send a stable identifier.
  const deviceId = (text(body.client_device_identifier) || device.name || "romm-client").slice(0, 256);
  let request;
  try {
    request = await ctx.host.frontend.quickConnect.initiate({
      deviceId,
      deviceName: device.name.slice(0, 256),
      client: device.client.slice(0, 256),
      version: device.version.slice(0, 128),
    });
  } catch (caught) {
    return error(400, `pairing could not start: ${messageOf(caught)}`);
  }
  const left = Math.floor((Date.parse(request.expiresAt) - Date.now()) / 1000);
  return json(200, {
    device_code: deviceCode(request.secret, device),
    user_code: request.code,
    verification_path: APPROVE_PATH,
    verification_path_complete: APPROVE_PATH,
    expires_in: Number.isFinite(left) && left > 0 ? left : 600,
    interval: POLL_SECONDS,
  });
}

/**
 * `POST /api/auth/device/token`: one poll of the Quick Connect request. The flow states are RFC 8628's
 * 400s, which both clients read from `detail`.
 *
 * The `device_id` answered names the device the code described; the plugin registers it on the
 * client's first signed-in request that uses it (`intake/pairing.ts`).
 */
async function deviceToken(ctx: Context): Promise<Response> {
  const code = readDeviceCode(text(jsonObject(ctx.body).device_code));
  if (code === null) return error(400, "expired_token");
  let answer;
  try {
    answer = await ctx.host.frontend.quickConnect.poll(code.secret);
  } catch {
    return error(400, "expired_token");
  }
  if (answer.status === "pending") return error(400, "authorization_pending");
  if (answer.status !== "approved") return error(400, "expired_token");
  return json(200, {
    // **`id` is declared non-null by Argosy's model**: an absent key decodes to `0`, and the client
    // fails later wherever it compares that id.
    id: 1,
    access_token: answer.token,
    device_id: pairedDeviceId(code.secret, code.device),
    scopes: SCOPES,
    // Ether's grant runs 30 days and is extended on use, so there is no date to report.
    expires_at: null,
  });
}

/**
 * `POST /api/client-tokens/exchange`: a one-time code made on Connect apps, exchanged for Ether's
 * token. No device is registered here: both clients register on their own once signed in.
 */
async function exchange(ctx: Context): Promise<Response> {
  const code = text(jsonObject(ctx.body).code).replace(/[\s-]/g, "").toUpperCase();
  if (code === "") return error(400, "Enter the pairing code from Ether.");
  let answer;
  try {
    answer = await ctx.host.frontend.exchangeCode(code);
  } catch {
    // Ether answers a 404 from a pairing path as its own 401, so the refusal is a 400 with words.
    return error(400, "That code is wrong or has expired. Make a new one in Ether.");
  }
  return json(200, { id: 1, raw_token: answer.token, name: "Ether", scopes: SCOPES, expires_at: null });
}

/** A request body as an object, or an empty one: these routes never fail on a body they can ignore. */
function jsonObject(raw: string): Record<string, unknown> {
  try {
    const parsed = JSON.parse(raw || "{}") as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function messageOf(caught: unknown): string {
  return (caught instanceof Error ? caught.message : String(caught)).slice(0, 160);
}
