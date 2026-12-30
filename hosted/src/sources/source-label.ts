// What Ether's History names a source: where the copy came from and how it was checked, and nothing
// else ("Minerva via TorBox · checksum matched"). The owner reads it beside the game's title and size.
//
// Written as the reply leaves (`wireReply`, `routes/kinds.ts`). Until then a source's `label` is the
// long form with its set and path, for the plugin's own log and reasons.

import type { Host } from "../host.ts";
// @marketplace import { originOf } from "../editions/stock.ts";
// @marketplace import { stockRecord } from "../editions/stock-record.ts";
import { debridOf } from "./release-files.ts";
import type { PlayableSource } from "./verify.ts";

/** Hosts a copy is downloaded or streamed from, by the end of their name. */
const HOSTS: ReadonlyArray<readonly [string, string]> = [
  // @full-only
  ["archive.org", "Internet Archive"],
  ["playstation.net", "PlayStation Network"],
  // @end-full
  ["tic80.com", "TIC-80"],
];

/** Where a URL's file is kept, in the owner's words: a known host's name, else the host itself. */
export function placeOf(url: string): string | undefined {
  const host = /^https?:\/\/(?:[^/@]*@)?([^/:?#]+)/i.exec(url)?.[1]?.toLowerCase();
  if (host === undefined) return undefined;
  return HOSTS.find(([suffix]) => host === suffix || host.endsWith(`.${suffix}`))?.[1] ?? host;
}

/** Where the sets' copies and torrents come from: the Marketplace version names neither, and is told by the source plugin. */
export interface Places {
  copies: string;
  torrents: string;
}
// @full-only
const PLACES: Places = { copies: "Internet Archive", torrents: "Minerva" };
// @end-full
// @marketplace const PLACES = { copies: "Saved copy", torrents: "Torrent" };

/**
 * The name for one source. `debrid` is the service that holds its torrent (`debridOf`), when known.
 *
 * - **checksum verified**: the plugin or Ether read the whole file and it is the catalogue's.
 * - **checksum matched**: the source lists the catalogue's checksum, and Ether checks the bytes against it.
 * - **matched by name**: no checksum of the catalogue's covers it, as a CHD or a set's own ZIP.
 */
export function sourceLabel(source: PlayableSource, debrid: string | null, places: Places = PLACES): string | undefined {
  if (source.origin === "structure") return source.label;
  const extra = source.origin === "extra" ? (/^update/i.test(source.label ?? "") ? "Update" : "DLC") : undefined;
  const disc = /^(?:archive|chd|chd-set):(\d+)$/.exec(source.id)?.[1];
  return [extra, whereFrom(source, debrid, places), disc === undefined ? undefined : `disc ${disc}`, extra === undefined ? howChecked(source) : undefined]
    .filter((part) => part !== undefined)
    .join(" · ");
}

function whereFrom(source: PlayableSource, debrid: string | null, places: Places): string {
  if (source.release !== undefined) {
    const indexer = source.release.candidate?.indexer;
    // @marketplace if (source.origin === "plugin") return originOf(source.release.file ?? "").origin ?? indexer ?? "Source plugin";
    if (source.origin === "usenet") return indexer === undefined ? "Usenet" : `${indexer} (Usenet)`;
    // @full-only
    return `${source.origin === "torrent" ? (indexer ?? "Torrent") : places.torrents} via ${debrid ?? "debrid"}`;
    // @end-full
    // @marketplace return `${originOf(source.release.candidate?.title ?? "").origin ?? (source.origin === "torrent" ? (indexer ?? "Torrent") : places.torrents)} via ${debrid ?? "debrid"}`;
  }
  const url = source.url ?? source.container?.volumes[0]?.url;
  if (url !== undefined) return placeOf(url) ?? "Unknown source";
  // @marketplace if (source.from === "copy:") return places.copies;
  // A set's own file is only ever kept from where its copies are: the debrid's copy is streamed.
  return source.from ?? (source.origin === "verified" ? "Saved copy" : places.copies);
}

function howChecked(source: PlayableSource): string {
  if (source.origin === "listed" || source.origin === "whole" || source.origin === "trusted") return "matched by name";
  if (source.origin === "verified" && source.url === undefined) return "checksum verified";
  if ((source.sha1s?.length ?? 0) > 0 || (source.crc32s?.length ?? 0) > 0) return "checksum matched";
  return source.origin === "verified" ? "checksum verified" : "matched by name";
}

/** A source as Ether is sent it: named, and without what is the plugin's own (`origin`, `from`). */
export async function wireSource(host: Host, source: PlayableSource): Promise<Omit<PlayableSource, "origin" | "from">> {
  const { origin: _origin, from: _from, ...wire } = source;
  // @full-only
  const label = sourceLabel(source, await debridOf(host, source.release?.infoHash));
  // @end-full
  // @marketplace const label = sourceLabel(source, await debridOf(host, source.release?.infoHash), (await stockRecord(host))?.from);
  if (label === undefined) return wire;
  // Ether's History names a release by its candidate's title and never by the label (`releaseFromHint`,
  // `kindresolver.go`), and by the game's own title without one. An indexer's keeps the title it was found by.
  if (wire.release === undefined || wire.release.candidate !== undefined) return { ...wire, label };
  return { ...wire, label, release: { ...wire.release, candidate: { title: label } } };
}
