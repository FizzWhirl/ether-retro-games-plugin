// RomM's API surface: which `/api/…` route answers which request. Grout and other RomM clients call
// these through Ether's frontend-adapter proxy. Split out of `plugin.ts` (architecture review,
// step 4); the handlers themselves live in `romm/`.

import { error, json, type Response } from "../http.ts";
import { virtualCollections } from "../romm/series.ts";
import { DeviceStore } from "../intake/devices.ts";
import { noteRommRequest } from "../intake/guided-setup.ts";
import {
  byHash,
  config,
  content,
  fileContent,
  heartbeat,
  me,
  refreshAchievements,
  permissions,
  platform,
  platformIdentifiers,
  platforms,
  rom,
  romIdentifiers,
  roms,
  type Context,
} from "../romm/routes.ts";
import {
  deleteSave,
  deleteSaves,
  device,
  deleteDevice,
  devices,
  markDownloaded,
  registerDevice,
  save,
  saveContent,
  saveSummary,
  saves,
  updateSave,
  updateDevice,
  uploadSave,
} from "../romm/saves.ts";
import { updateRomUser } from "../romm/rom-user.ts";
import { PAIRING_PREFIX, PUBLIC_PREFIX, pairingRoute, publicRoute } from "../romm/pairing.ts";
import { adoptPairedDevice, pairedIdNamed } from "../intake/pairing.ts";
import { deleteStates, state, stateContent, stateIdentifiers, stateScreenshot, states, updateState, uploadState } from "../romm/states.ts";
import { deleteScreenshot, screenshot, screenshotContent, uploadScreenshot } from "../romm/screenshots.ts";
import { firmware, firmwareContent, firmwareIdentifiers } from "../romm/firmware.ts";
import { completeSession, negotiate, session, sessions } from "../romm/sync.ts";
import {
  activity,
  activityHeartbeat,
  clearActivity,
  deletePlaySession,
  ingestPlaySessions,
  playSessions,
} from "../romm/play-sessions.ts";
import {
  collection,
  collectionIdentifiers,
  collections,
  createCollection,
  deleteCollection,
  smartCollections,
  updateCollection,
} from "../romm/collections.ts";

/**
 * The RomM route for a request, or `undefined` when the path is not one of RomM's.
 *
 * Order matters in two places, and each says why: `identifiers` and `summary`/`content` must be
 * tested before the `/{id}` patterns that would otherwise swallow them.
 */
export async function rommRoute(ctx: Context, route: string, method: string): Promise<Response | undefined> {
  // **Unsigned requests are answered before anything else, and touch nothing**: Ether relays a public
  // GET under `/.public` refusing every host call, and a pairing POST under `/.pairing` allowing one
  // pairing call (`romm/pairing.ts`). Neither is a signed-in device, so neither is noted for setup.
  if (route.startsWith(`${PUBLIC_PREFIX}/`)) return publicRoute(route, method) ?? error(404, `no route for ${method} ${route}`);
  if (route.startsWith(`${PAIRING_PREFIX}/`)) return (await pairingRoute(ctx, route, method)) ?? error(404, `no route for ${method} ${route}`);
  const response = await rommRouteWithoutSetupNote(ctx, route, method);
  // What the guided setup's last two steps wait for. A failed note never fails the client's request.
  if (response !== undefined) await noteRommRequest(ctx.host.kv, { method, path: route, headers: ctx.headers }, response.status).catch(() => undefined);
  return response;
}

async function rommRouteWithoutSetupNote(ctx: Context, route: string, method: string): Promise<Response | undefined> {
  if (route === "/api/heartbeat" && method === "GET") return heartbeat();
  if (route === "/api/config" && method === "GET") return config();
  // **A device paired through Ether is registered on its first signed-in request** that names it,
  // because the pairing request could not store it (`intake/pairing.ts`).
  const viewer = ctx.signedIn;
  if (viewer !== null && route.startsWith("/api/")) {
    const id = pairedIdNamed({
      route,
      deviceIdQuery: ctx.query.get("device_id") ?? "",
      json: () => (isJsonBody(ctx) ? ctx.body : ""),
    });
    if (id !== "") await adoptPairedDevice(ctx.host.kv, id, viewer);
    // A device that only reads is in use all the same (`MAX_DEVICES`). One that writes is seen by its route.
    const reading = method === "GET" ? (/^\/api\/devices\/([^/]+)$/.exec(route)?.[1] ?? (ctx.query.get("device_id") ?? "").trim()) : "";
    if (reading !== "") await new DeviceStore(ctx.host.kv, viewer).seen(reading);
  }
  if (route === "/api/users/me" && method === "GET") return me(ctx);
  const raRefresh = /^\/api\/users\/(\d+)\/ra\/refresh$/.exec(route);
  if (raRefresh && method === "POST") return refreshAchievements(ctx, Number.parseInt(raRefresh[1]!, 10));

  // `identifiers` before the collection routes, for the same reason `/summary` comes before
  // `/{id}` below: `/api/platforms/identifiers` is not a platform id and `/api/roms/identifiers`
  // is not a rom id.
  if (route === "/api/permissions/me" && method === "GET") return permissions();
  if (route === "/api/platforms/identifiers" && method === "GET") return platformIdentifiers(ctx);
  if (route === "/api/roms/identifiers" && method === "GET") return romIdentifiers(ctx);
  if (route === "/api/platforms" && method === "GET") return platforms(ctx);
  if (route === "/api/collections/virtual" && method === "GET") return virtualCollections(ctx);
  const platformMatch = /^\/api\/platforms\/(\d+)$/.exec(route);
  if (platformMatch && method === "GET") return platform(ctx, Number.parseInt(platformMatch[1]!, 10));
  if (route === "/api/roms/by-hash" && method === "GET") return byHash(ctx);
  if (route === "/api/roms" && method === "GET") return roms(ctx);

  // **What a person keeps is kept for a viewer** (ADR-0085): saves, states, sync, devices, their own
  // collections, a game's rating and status, play sessions, now playing and gallery screenshots are
  // filed under the request's viewer, and a route that reads `ctx.viewer` is refused 401 with none
  // (`Context.viewer`). Ether's proxy sends a viewer with every signed-in request.

  // Collections and favourites (`romm/collections.ts`). `/smart` and `/identifiers` before `/{id}`,
  // which only matches digits anyway.
  if (route === "/api/collections" && method === "GET") return collections(ctx);
  if (route === "/api/collections" && method === "POST") return createCollection(ctx);
  if (route === "/api/collections/identifiers" && method === "GET") return collectionIdentifiers(ctx);
  if (route === "/api/collections/smart" && method === "GET") return smartCollections(ctx);
  const collectionMatch = /^\/api\/collections\/(\d+)$/.exec(route);
  if (collectionMatch) {
    const id = Number.parseInt(collectionMatch[1]!, 10);
    if (method === "GET") return collection(ctx, id);
    if (method === "PUT") return updateCollection(ctx, id);
    if (method === "DELETE") return deleteCollection(ctx, id);
    return error(405, `${method} is not supported on a collection`);
  }

  // Saves. `/summary` and `/content` before `/{id}`, because the id pattern would
  // otherwise swallow both and answer a 400 for a numeric parse nobody asked for.
  if (route === "/api/saves" && method === "GET") return saves(ctx);
  if (route === "/api/saves" && method === "POST") return uploadSave(ctx);
  if (route === "/api/saves/summary" && method === "GET") return saveSummary(ctx);
  if (route === "/api/saves/delete" && method === "POST") return deleteSaves(ctx);
  const saveContentMatch = /^\/api\/saves\/(\d+)\/(content|download)$/.exec(route);
  if (saveContentMatch && method === "GET") {
    return saveContent(ctx, Number.parseInt(saveContentMatch[1]!, 10));
  }
  const saveMatch = /^\/api\/saves\/(\d+)$/.exec(route);
  if (saveMatch) {
    const id = Number.parseInt(saveMatch[1]!, 10);
    if (method === "GET") return save(ctx, id);
    if (method === "PUT") return updateSave(ctx, id);
    if (method === "DELETE") return deleteSave(ctx, id);
    return error(405, `${method} is not supported on a save`);
  }
  const downloadedMatch = /^\/api\/saves\/(\d+)\/downloaded$/.exec(route);
  if (downloadedMatch && method === "POST") {
    return markDownloaded(ctx, Number.parseInt(downloadedMatch[1]!, 10));
  }

  // Save states (`romm/states.ts`). The fixed paths and `/content` before `/{id}`, as for saves.
  if (route === "/api/states" && method === "GET") return states(ctx);
  if (route === "/api/states" && method === "POST") return uploadState(ctx);
  if (route === "/api/states/identifiers" && method === "GET") return stateIdentifiers(ctx);
  if (route === "/api/states/delete" && method === "POST") return deleteStates(ctx);
  const stateFileMatch = /^\/api\/states\/(\d+)\/(content|screenshot)$/.exec(route);
  if (stateFileMatch && method === "GET") {
    const id = Number.parseInt(stateFileMatch[1]!, 10);
    return stateFileMatch[2] === "content" ? stateContent(ctx, id) : stateScreenshot(ctx, id);
  }
  const stateMatch = /^\/api\/states\/(\d+)$/.exec(route);
  if (stateMatch) {
    const id = Number.parseInt(stateMatch[1]!, 10);
    if (method === "GET") return state(ctx, id);
    if (method === "PUT") return updateState(ctx, id);
    return error(405, `${method} is not supported on a state`);
  }

  // Gallery screenshots (RomM 5, `romm/screenshots.ts`). `/content` before `/{id}`, as for saves.
  if (route === "/api/screenshots" && method === "POST") return uploadScreenshot(ctx);
  const screenshotContentMatch = /^\/api\/screenshots\/(\d+)\/content$/.exec(route);
  if (screenshotContentMatch && method === "GET") {
    return screenshotContent(ctx, Number.parseInt(screenshotContentMatch[1]!, 10));
  }
  const screenshotMatch = /^\/api\/screenshots\/(\d+)$/.exec(route);
  if (screenshotMatch) {
    const id = Number.parseInt(screenshotMatch[1]!, 10);
    if (method === "GET") return screenshot(ctx, id);
    if (method === "DELETE") return deleteScreenshot(ctx, id);
    return error(405, `${method} is not supported on a screenshot`);
  }

  if (route === "/api/devices" && method === "GET") return devices(ctx);
  if (route === "/api/devices" && method === "POST") return registerDevice(ctx);
  // **Remote installs: there are never any queued.** Argosy drains `installs/claim` on every start
  // and return to the foreground; a 404 there logged a warning each time. An empty list is the true
  // answer (docs/romm-api.md, "Known gaps": the device socket that would nudge it cannot be served).
  const claimMatch = /^\/api\/devices\/([^/]+)\/installs\/claim$/.exec(route);
  if (claimMatch && method === "POST") {
    const id = claimMatch[1]!;
    if (!(await new DeviceStore(ctx.host.kv, ctx.viewer).get(id))) return error(404, `Device with ID ${id} not found`);
    return json(200, []);
  }
  const deviceMatch = /^\/api\/devices\/([^/]+)$/.exec(route);
  if (deviceMatch) {
    const id = deviceMatch[1]!;
    if (method === "GET") return device(ctx, id);
    if (method === "PUT") return updateDevice(ctx, id);
    if (method === "DELETE") return deleteDevice(ctx, id);
    return error(405, `${method} is not supported on a device`);
  }

  // Save sync. Grout negotiates before every sync and closes the session after it; neither has a
  // fallback on the client, so a missing route here is a sync that never starts.
  if (route === "/api/sync/negotiate" && method === "POST") return negotiate(ctx);
  if (route === "/api/sync/sessions" && method === "GET") return sessions(ctx);
  const syncCompleteMatch = /^\/api\/sync\/sessions\/(\d+)\/complete$/.exec(route);
  if (syncCompleteMatch && method === "POST") {
    return completeSession(ctx, Number.parseInt(syncCompleteMatch[1]!, 10));
  }
  const syncSessionMatch = /^\/api\/sync\/sessions\/(\d+)$/.exec(route);
  if (syncSessionMatch && method === "GET") return session(ctx, Number.parseInt(syncSessionMatch[1]!, 10));

  // Play sessions and "now playing" (`romm/play-sessions.ts`). Argosy uploads, pulls and heartbeats.
  if (route === "/api/play-sessions" && method === "POST") return ingestPlaySessions(ctx);
  if (route === "/api/play-sessions" && method === "GET") return playSessions(ctx);
  const playSessionMatch = /^\/api\/play-sessions\/(\d+)$/.exec(route);
  if (playSessionMatch && method === "DELETE") return deletePlaySession(ctx, Number.parseInt(playSessionMatch[1]!, 10));
  if (route === "/api/activity/heartbeat" && method === "POST") return activityHeartbeat(ctx);
  if (route === "/api/activity/heartbeat" && method === "DELETE") return clearActivity(ctx);
  if (route === "/api/activity" && method === "GET") return activity(ctx);
  const activityRomMatch = /^\/api\/activity\/rom\/(\d+)$/.exec(route);
  if (activityRomMatch && method === "GET") return activity(ctx, Number.parseInt(activityRomMatch[1]!, 10));

  // Firmware. `/identifiers` and `/content` before the list, because `/api/firmware` would
  // otherwise be the only prefix a plain equality test matches and both would 404.
  if (route === "/api/firmware/identifiers" && method === "GET") {
    return await firmwareIdentifiers(ctx.host);
  }
  const firmwareContentMatch = /^\/api\/firmware\/(\d+)\/content\/(.+)$/.exec(route);
  if (firmwareContentMatch && (method === "GET" || method === "HEAD")) {
    const firmwareId = Number.parseInt(firmwareContentMatch[1] ?? "", 10);
    if (!Number.isFinite(firmwareId)) return error(400, "firmware id must be an integer");
    const biosName = firmwareContentMatch[2] ?? "";
    return logDownload(ctx, "bios", firmwareId, biosName, await firmwareContent(ctx.host, firmwareId, biosName));
  }
  if (route === "/api/firmware" && method === "GET") {
    return await firmware(ctx.host, ctx.query.get("platform_id"));
  }

  // One file by its own id (RomM 5): the id is a file id, not a rom id (`romFileId`).
  const fileContentMatch = /^\/api\/roms\/(\d+)\/files\/content\/(.+)$/.exec(route);
  if (fileContentMatch && (method === "GET" || method === "HEAD")) {
    const fileId = Number.parseInt(fileContentMatch[1]!, 10);
    const fileName = fileContentMatch[2] ?? "";
    return logDownload(ctx, "file", fileId, fileName, await fileContent(ctx, fileId, fileName));
  }

  const contentMatch = /^\/api\/roms\/(\d+)\/content\/(.+)$/.exec(route);
  if (contentMatch && (method === "GET" || method === "HEAD")) {
    const id = Number.parseInt(contentMatch[1] ?? "", 10);
    const filename = contentMatch[2] ?? "";
    if (!Number.isFinite(id)) return error(400, "rom id must be an integer");
    return logDownload(ctx, "rom", id, filename, await content(ctx, id, filename));
  }

  // The user's rating, status and flags for a game (`romm/rom-user.ts`). Argosy writes one field at a time.
  const propsMatch = /^\/api\/roms\/(\d+)\/props$/.exec(route);
  if (propsMatch && method === "PUT") return updateRomUser(ctx, Number.parseInt(propsMatch[1]!, 10));

  const detailMatch = /^\/api\/roms\/(\d+)$/.exec(route);
  if (detailMatch && method === "GET") {
    const id = Number.parseInt(detailMatch[1] ?? "", 10);
    return rom(ctx, id);
  }
  // **No game here has a Steam id** (Argosy 3.6 looks up a Steam game's physical record by its app
  // id): RomM's "no such game" is a 404, which Argosy reads as missing rather than as a failure.
  if (route === "/api/roms/by-metadata-provider" && method === "GET") return error(404, "no game carries that metadata provider id");
  if (/^\/api\/roms\/[^/]+$/.test(route) && method === "GET") {
    // A non-numeric id reached the detail route: say so rather than 404, so the
    // client learns its URL is wrong instead of that the game is missing.
    return error(400, "rom id must be an integer");
  }
  return undefined;
}

/**
 * One line in the plugin log for each download a client asks for, and how it was answered.
 *
 * Ether's calls log keeps 200 rows and the maintenance job fills it within minutes, so by the time
 * anyone asks what a device requested, the request is gone (three times on 2026-11-29). The plugin
 * log lasts far longer. `HEAD` is left out: a client probes with it before each `GET`.
 */
function logDownload(ctx: Context, kind: "rom" | "file" | "bios", id: number, name: string, response: Response): Response {
  if (ctx.method === "HEAD") return response;
  const agent = Object.entries(ctx.headers ?? {}).find(([header]) => header.toLowerCase() === "user-agent")?.[1] ?? "";
  console.log(`[download] ${kind} ${id} ${JSON.stringify(name)} -> ${response.status} (${agent.slice(0, 40) || "no agent"})`);
  return response;
}

/** A small JSON body, read as text without touching a staged upload. */
function isJsonBody(ctx: Context): boolean {
  if (ctx.uploadParts !== undefined || ctx.bodyStaged !== undefined) return false;
  return /json/i.test(ctx.contentType ?? ctx.headers["content-type"] ?? "");
}
