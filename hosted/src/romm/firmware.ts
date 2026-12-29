// RomM's firmware routes: what BIOS each platform needs, and the file itself where it can be had.
//
// The list is useful on its own: Grout's `bios` package keeps its own tables of where each file belongs
// on a device, and `bios.Match` pairs those against whatever `GET /api/firmware` returns.
//
// A file comes from the BIOS repository, checked against the manifest's SHA-1 (`bios-file.ts`), never
// from the operator's disk: Ether's `folders` service lists and hashes files but never gives their
// contents (`docs/upstream/contract.md`), and the plugin asks for no folder. A file the repository does
// not hold answers 503 with the reason, because "the plugin cannot serve this" and "this platform needs
// no BIOS" are different answers and a client must be able to tell them apart.

import { error, json, type Response } from "../http.ts";
import type { Host } from "../host.ts";
import {
  FirmwareStore,
  parseManifest,
  type FirmwarePayload,
  type Manifest,
} from "../sources/firmware.ts";
import { LIBRARY_KEY } from "../library.ts";
import { biosAvailable, biosBlob, loadHeldBios } from "../sources/bios-file.ts";
import { BIOS_MANIFEST_JSON } from "../sources/bios_manifest.ts";
import { platformId } from "./payload.ts";

/** The parsed manifest, built once. */
let parsed: Manifest | null = null;

function manifest(): Manifest {
  if (parsed === null) parsed = parseManifest(BIOS_MANIFEST_JSON);
  return parsed;
}

/** A store over the embedded manifest. */
export async function firmwareStore(_host: Host): Promise<FirmwareStore> {
  return new FirmwareStore(manifest());
}

/**
 * One row per manifest entry, with the platform id this adapter uses everywhere.
 *
 * **A file the BIOS repository holds is reported present.** Argosy skips every row marked
 * `missing_from_fs` (`BiosRepository.reconcilePlatformFirmware`), so with every row missing it
 * offered no BIOS at all. The file is fetched and its SHA-1 checked when it is asked for
 * (`firmwareContent`, `bios-file.ts`), so a claim that fails there is a download refused, never a
 * wrong file.
 */
export async function firmwareRows(store: FirmwareStore): Promise<FirmwarePayload[]> {
  const rows: FirmwarePayload[] = [];
  for (const slug of store.platforms()) {
    const id = platformId(slug);
    for (const { name, entry } of store.forPlatform(slug)) {
      const payload = store.payload(slug, name, entry);
      payload.platform_id = id;
      if (biosAvailable(entry)) {
        payload.missing_from_fs = false;
        payload.full_path = payload.file_path;
      }
      rows.push(payload);
    }
  }
  return rows;
}

/**
 * `GET /api/firmware?platform_id=N`, in the shape Grout decodes.
 *
 * An empty list is the honest answer for a platform whose BIOS this build does not know: RomM's
 * manifest covers 53 platforms, and the client reads an empty list as "this platform needs
 * none". A `platform_id` naming a platform we have never heard of is *also* an empty list
 * rather than a 404, because the two are indistinguishable to a client that only wants to know
 * what to install.
 */
export async function firmware(host: Host, platformIdParam: string | null): Promise<Response> {
  await loadHeldBios(host);
  const store = await firmwareStore(host);
  let rows = await firmwareRows(store);
  const wanted = platformIdParam === null ? 0 : Number.parseInt(platformIdParam, 10) || 0;
  if (wanted !== 0) rows = rows.filter((row) => row.platform_id === wanted);
  return json(200, rows);
}

/**
 * Each platform's BIOS rows, by platform slug, for the platform payload's `firmware`.
 *
 * Argosy learns a platform's BIOS files only from that field (`syncPlatformMetadata`); it never
 * asks `GET /api/firmware`.
 */
export async function firmwareByPlatform(host: Host): Promise<Map<string, FirmwarePayload[]>> {
  await loadHeldBios(host);
  const store = await firmwareStore(host);
  const rows = await firmwareRows(store);
  const bySlug = new Map<string, FirmwarePayload[]>();
  for (const slug of store.platforms()) {
    const id = platformId(slug);
    bySlug.set(
      slug,
      rows.filter((row) => row.platform_id === id),
    );
  }
  return bySlug;
}

/** `GET /api/firmware/identifiers` — the ids, sorted, so a client can diff two answers. */
export async function firmwareIdentifiers(host: Host): Promise<Response> {
  await loadHeldBios(host);
  const store = await firmwareStore(host);
  const ids = (await firmwareRows(store)).map((row) => row.id);
  ids.sort((a, b) => a - b);
  return json(200, ids);
}

/**
 * `GET /api/firmware/{id}/content/{filename}`.
 *
 * The file, or a 503 when there is no copy to serve, and deliberately not a 404: the firmware
 * entry exists and is identified. A 404 would tell a client "no such firmware" and it would stop
 * looking.
 */
export async function firmwareContent(host: Host, id: number, filename: string): Promise<Response> {
  await loadHeldBios(host);
  const store = await firmwareStore(host);
  const found = store.identify(id);
  if (found === null) return error(404, `no firmware with id ${id}`);
  // A client asking for a name this entry does not have is its own error, and saying so beats
  // serving whichever file happens to be there.
  if (filename !== "" && filename.toLowerCase() !== found.name.toLowerCase()) {
    return error(404, `firmware ${id} is ${found.name}, not ${filename}`);
  }
  // The one file, fetched from the BIOS repository if the cache does not hold it and served only
  // when its SHA-1 is the manifest's (`bios-file.ts`). Ether serves the cached blob itself,
  // rechecking capability, viewer and library, and honouring `Range`.
  const fetched = await biosBlob(host, found.name, found.entry);
  if ("ref" in fetched) return { status: 200, body: "", blob: { libraryKey: LIBRARY_KEY, ref: fetched.ref } };
  const why = fetched.reason;

  return json(503, {
    detail:
      `${found.name} is known to the manifest, but there is no copy to serve. ${why} ` +
      "The operator's own copy cannot be read either: " +
      "Ether's folder service exposes list, stat and hash and never file contents.",
    firmware_id: id,
    file_name: found.name,
    platforms: [found.slug],
    workaround:
      "Place the file in the client's own BIOS directory. Grout matches firmware by name against what " +
      "GET /api/firmware reports, so the list above is still enough to know what is needed.",
  });
}
